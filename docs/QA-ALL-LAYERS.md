# All-layers check (`scripts/qa-all-layers.mjs`)

One command that proves, against a running app, that every registered data
layer loads, every camera pack answers, every missing key switches its feature
off with a short note, and the console and the server logs stay clean. It is
strict by default: anything that did not load and is not an expected
"key not set / not configured / needs input / by design" result is a failure.

The pure core is pinned by `src/qaAllLayers.test.mjs`
(`node --import=./build/registerVue.js --test src/qaAllLayers.test.mjs`; no
network). The harness itself talks only to the app's own server and page; it
never calls a provider directly, so the server's budgets and floors apply.

The LIVE camera wall, FOLLOW THE SUN and the camera panel's fold, bigger view
and save are not driven by this run; they have their own checks
(`scripts/qa-camera-wall.mjs`, `scripts/qa-camera-patrol.mjs`,
`scripts/qa-cctv-finish.mjs`), see
[CCTV-CLIENT-STATES.md](CCTV-CLIENT-STATES.md) section 9.5.

## What a run proves

1. **Boot**: the page draws a frame, reaches "ready" and logs no error or
   warning that is not on the allowlist.
2. **Layers**: every layer the running app registers is switched on alone, at
   the view where it was seen to load, until it settles; then switched off.
   A layer the app has and the plan does not know fails ("no plan"), so a new
   layer cannot slip through untested.
3. **Cameras**: `/api/cctv/status` before and after, the catalog
   `/api/cctv/sources`, one row per pack, the required packs, an optional
   baseline comparison, paced frame samples (stills with `?lastGood=1`, HLS
   with a lease, mp4/webm by Range), and an in-page check: the active picture
   refreshes by itself, no broken image, the longest main-thread pause, a held
   (slow) picture recovers, and the key notes of keyed packs.
4. **Features**: map sources (the keyed imagery chips), voice and typed chat
   without a key, News Local, the street-level chip, the camera key notes.
5. **Logs**: every server error or warning line is classified; one that
   belongs to no failed or tolerated item fails the run.

## Commands

From the repository root. Always start the dev server with `env -u HOST`
(a conda shell exports `HOST`) and `--strictPort`, on a port of its own.

```sh
RAW="${TMPDIR:-/tmp}/gev-qa-raw"; mkdir -p "$RAW" qa-artifacts/all-layers

# the web version, its own server, raw output outside the project folder
env -u HOST PORT=4320 node node_modules/vite/bin/vite.js --strictPort \
  > "$RAW/dev.out.log" 2> "$RAW/dev.err.log" &
DEV_PID=$!

# once per camera catalog (again whenever a key adds cameras)
node scripts/qa-all-layers.mjs --warm-terrain --url http://localhost:4320

# the full run
node scripts/qa-all-layers.mjs --url http://localhost:4320 --label dev \
  --server-stderr "$RAW/dev.err.log" --server-stdout "$RAW/dev.out.log" \
  --baseline <cctv-sources-keyless-before.json> \
  --require-packs austin,tfl,ontario,wsdot,ohio,ottawa,north-carolina,idaho,oregon \
  --expect-keys aisstream,firms,tomtom,mapillary,opensky,worldnewsapi,cesium-ion \
  --expect-unset google-maps,openai,gemini,liveuamap,launch-library

kill -TERM "$DEV_PID"

# cameras only, without the thirteen camera keys: keyless packs still there
env -u HOST PORT=4321 ONTARIO_511_API_KEY= OTTAWA_CAMERA_CERTIFICATE= TFL_APP_KEY= \
  WSDOT_API_KEY= OHGO_API_KEY= DRIVENC_API_KEY= IDAHO_511_API_KEY= \
  ODOT_TRIPCHECK_API_KEY= GA511_API_KEY= UDOT_API_KEY= AZ511_API_KEY= \
  NEVADA_511_API_KEY= LA511_API_KEY= node node_modules/vite/bin/vite.js --strictPort \
  > "$RAW/keyless.out.log" 2> "$RAW/keyless.err.log" &
node scripts/qa-all-layers.mjs --url http://localhost:4321 --label keyless \
  --no-layers --no-features --no-frames \
  --server-stderr "$RAW/keyless.err.log" --server-stdout "$RAW/keyless.out.log" \
  --require-packs austin,tfl,wsdot

# the packaged desktop app (see the desktop spec for the binary and its switches)
node scripts/qa-all-layers.mjs --connect http://127.0.0.1:9339 --label app \
  --server-log <profile>/logs/server.log --desktop-log <profile>/logs/desktop.log

# the web version and the app side by side
node scripts/qa-all-layers.mjs --compare qa-artifacts/all-layers/report-dev.json \
  qa-artifacts/all-layers/report-app.json
```

Wait at least 20 s after a warm-up before stopping its server: the height
cache is written every 15 s and not at exit.

## Flags

| Flag                                                          | Meaning                                                                                                            |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `--url <http(s) address>`                                     | the app to drive (default `http://localhost:4173`, or `QA_BASE_URL`)                                               |
| `--connect <devtools address>`                                | attach to a running browser or the desktop app instead of launching Chrome for Testing                             |
| `--label <name>`                                              | names the report files (`report-<label>.json/.md`); 1 to 24 of `a-z0-9-`; default `dev`, or `app` with `--connect` |
| `--out-dir <dir>`                                             | where reports go (default `qa-artifacts/all-layers`)                                                               |
| `--json <file>`, `--md <file>`                                | the report paths, if not the default                                                                               |
| `--only <ids>`, `--skip <ids>`                                | limit the layer phase; an `--only` id that does not exist fails                                                    |
| `--no-layers`, `--no-features`, `--no-cameras`, `--no-frames` | leave a phase out (with both `--no-layers --no-features` no browser is opened)                                     |
| `--origin user\|programmatic`                                 | how layers are switched on (default `user`)                                                                        |
| `--tolerate <items>`                                          | `layer:<id>`, `layer:<id>@<view>`, `pack:<pack>`, `terrain-backfill`; see Tolerations                              |
| `--require-packs <packs>`                                     | these camera packs must list cameras                                                                               |
| `--expect-keys <ids>`                                         | these key-registry ids must be reported set by `/api/setup/status`, else `key:<id>` fails                          |
| `--expect-unset <ids>`                                        | these ids must be reported unset (their features must show the key note)                                           |
| `--per-pack <1\|2>`                                           | frame samples per pack (at most 2)                                                                                 |
| `--server-stderr`, `--server-stdout`                          | the dev server's two output files                                                                                  |
| `--server-log`, `--desktop-log`                               | the desktop app's combined server log and its own log                                                              |
| `--baseline <file>`                                           | a catalog summary to compare against (packs must keep their cameras)                                               |
| `--write-baseline <file>`                                     | write this run's catalog summary                                                                                   |
| `--no-frame-state`, `--no-pack-status`                        | accept a camera server without the `X-CCTV-Frame-State` header or the status route (older code only)               |
| `--software-gl`                                               | force SwiftShader instead of Metal                                                                                 |
| `--headful`                                                   | show the launched browser window                                                                                   |
| `--warm-terrain`                                              | mode: fetch the camera ground heights once, no browser (see below)                                                 |
| `--warm-max-min <min>`                                        | time limit of the warm-up (default 60)                                                                             |
| `--compare <a.json> <b.json>`                                 | mode: compare two reports item by item                                                                             |

There is no `--help`; an unknown flag prints a one-line usage error and exits 3.

## Exit codes

`0` everything passed or was skipped for a named reason; `1` something failed;
`2` the run was not valid (target unreachable, server restarted during the run,
window hidden or screen locked, a log file unreadable): repeat it, do not count
it; `3` usage error or harness crash; `130` interrupted (the report is still
written).

## Statuses

Pass: `LOADED` (items on the globe), `LOADED-EMPTY` (the feed answered with
nothing, for layers where that is normal), `LOADED-PARTIAL`, `LOADED-FALLBACK`
(a keyless stand-in; fails if the key that would replace it is set), `PASS`,
`LIVE` (camera frame is a live picture), `STREAM` (video answered), `LISTED`
(pack listed without a frame sample).

Skipped for a named reason (not a failure): `KEY NOT SET` (only with the clean
key note and no warning), `NOT CONFIGURED`, `NEEDS INPUT` (interactive layers),
`OFF`, `BY-DESIGN` (a pack that has no frames by design), `NOT SAMPLED`,
`TOLERATED` (with evidence), `SKIPPED` (a feature step that would cost money or
whose key state is unknown).

A keyed camera pack that the keyed slot limit left without a camera (its row
says "the keyed camera slots are full" and it lists none) is `SKIPPED`; a
thinned pack that still lists cameras is sampled like any pack.

In the baseline comparison, a `world-cameras` id that the `oregon` pack serves
now counts as kept, and the row's note ends `(<n> now served by oregon)`.

Everything else fails: `FAILED`, `STALE`, `PLACEHOLDER`, `PENDING` at the end,
a key that is set but refused, a key layer that warns.

## Allowlists

Console (each only in its scope):

| id                                       | why                                                                                                             |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `rail-optional-pack`                     | optional rail packs are not built in this checkout; the layer reads 404 as "none" (R4); only while `rail` is on |
| `story-iframe-allow`                     | Chrome advisory about a test-pinned attribute of the story video frame; only while `bhote-koshi-2026` is on     |
| `story-embed`                            | messages from inside the third-party video player of the story layer                                            |
| `vite-client`                            | the dev server's own client, not the application                                                                |
| `gl-software-fallback`, `gl-driver-perf` | Chrome/ANGLE notes under SwiftShader; only with `--software-gl`                                                 |
| `voice-token-keyless`                    | R1: without a key a mic press or chat send asks `/api/voice/status` first and gets no 503; one is allowed       |

Server log: `cctv-catalog-cap` (R7), and a camera pack's own "not set" line
while that pack is `KEY NOT SET`. A line that belongs to an item already shown
as failed or tolerated is printed with it ("explained"); the owner comes from
the line's prefix (for example `[launch-library-proxy]` belongs to
`layer:rocket-launches`, the only layer its `/api/launches` serves), so the
same line still fails while that layer is `LOADED`. Everything else fails,
with three exceptions about where a line comes from:

- Standard output is information in the web run (`--server-stdout`): the
  report lists its key notes and its hints (lines with a warning word), and
  judges none of them.
- In the app's combined `server.log` (no stream markers) a line with a warning
  word is judged, except the frame broker's two information lines
  (`STDOUT_INFO_LINES`: `[CCTV] camera frame unavailable: id=…` and
  `[CCTV] more camera frames are unavailable; …`), which the server prints
  only on standard output. They are listed as hints of that log, as on the
  web; marked `err`, or in the stderr file, they still fail.
- The desktop log (`--desktop-log`): a `failure` line always fails; a page
  line written after the harness attached was seen live; a page line from
  before the attach is judged by its text. The one exception: the bytes that
  the previous valid run of the same label (the report at `--json`) already
  read of the same app session's log (same first `app pid=` line) are listed
  as "earlier", not judged again. Each report keeps that mark; after an
  invalid run only the last valid run's mark counts, and a new app session or
  a log that started afresh is judged in full.

## Residuals (left on purpose, counted in every report)

- **R1**: none since 2026-11-22. Without an OpenAI or Gemini key a mic press
  or chat send first asks `POST /api/voice/status` and then does not ask the
  token or chat route, so no 503 line appears. The rule still allows one 503
  "Failed to load resource" line per press, only on that action, for the case
  that check fails or takes longer than 2 s and the page sends the request as
  before.
- **R4**: one 404 line when the page asks for a rail pack that is not built.
- **R6**: a camera position the community terrain service has no height for
  costs one 502 line per camera enable until the service has one.
- **R7**: the `[CCTV] source catalog exceeds cap` line, allowed by name while
  it is still a warning.

## Tolerations

A provider outage is excused only by naming it, and the harness accepts the
name only when it can print evidence; without evidence the item stays FAILED.
A refused key is never tolerated.

- `pack:<pack>`: the pack's status row says the provider did not answer
  (`http-5xx`, `http-429`, `timeout`, `network`, `rate-limited`); or the item
  is in the script's `PRE_EXISTING` list (Tarktee, Taiwan); or, with a
  baseline, the pack had no cameras before either, or 80 % of the other packs
  served live pictures in the same run. A pack that lost its catalog against
  the baseline needs provider evidence.
- `layer:<id>[@<view>]`: `PRE_EXISTING`, or the app's own proxy answered 502,
  503 or 504 for that provider, or the feed says it serves older data.
- `terrain-backfill`: `terrain-warm.json` exists and lists chunks the service
  did not answer. A complete warm-up younger than 24 h excuses nothing.

## Terrain warm-up (`--warm-terrain`)

Reads the camera list, then asks the app's own `/api/terrain/heights` for every
camera position in chunks of 64, waiting out the community service's pauses
(429/502: `Retry-After` or 65 s). It never contacts the service itself. It
writes `<out-dir>/terrain-warm.json` with `complete`, `incomplete`,
`verifyFailed` and the counts, and exits 0 only when complete. A server that
stops answering mid-run, or a camera list that is still loading, gives exit 2
and no record. **Run `--warm-terrain` again after a key adds cameras.**

## Where things go

- Reports: `qa-artifacts/all-layers/report-<label>.json` and `.md` (git-ignored).
  The Markdown is the morning report: what works, works with a stand-in,
  waiting on keys, could not verify, failed, left on purpose, provider limits,
  server log, changed since the last run.
- `qa-artifacts/all-layers/pacing.json`: when the last camera phase and frame
  samples ran against each server. The harness waits a minute between two
  camera phases against one server and paces frame samples (at most one a
  second overall, two per provider), so the providers' limits hold.
- `qa-artifacts/all-layers/terrain-warm.json`: the warm-up record.
- **Raw server output never goes into the project folder.** Keep it in a
  temporary folder (`$TMPDIR/gev-qa-raw`). Everything the harness writes or
  prints passes one scrub: key values, authorization values, UUIDs, long hex
  runs and JWT-shaped tokens become `REDACTED`, and server excerpts are cut to
  200 characters.
