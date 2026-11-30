#!/bin/zsh
# Rebuilds every artwork file of the opening from the two media files.
#
# usage: zsh scripts/intro-artwork/run_all.sh [--out <folder>] [--work <folder>] [--defaults] [<video> [<song>]]
#   <video>, <song>  default public/intro/media/intro.mp4 and loading.mp3 of the project
#   --out            write the results into <folder>, laid out like the project (default: the
#                    project itself); a look table already there is the one that is refreshed
#   --work           frames, logs and previews (default: intro-artwork in the temporary folder)
#   --defaults       write the artwork's full defaults into the look table (for a new video)
#                    instead of refreshing only what is measured
# Order matters (each step reads what the one before wrote). About 3 minutes; headless Chrome
# only, always muted; no dev server and no network. See README.md.
set -eu
HERE=${0:A:h}
ROOT=${HERE:h:h}
export MX_ARTWORK_LOOK=refresh
while (( $# )); do
  case $1 in
    --out) export MX_ARTWORK_OUT=${2:A}; shift 2 ;;
    --work) export MX_ARTWORK_WORK=${2:A}; shift 2 ;;
    --defaults) export MX_ARTWORK_LOOK=defaults; shift ;;
    -h|--help) sed -n '2,12p' $0; exit 0 ;;
    -*) echo "run_all: unknown option $1" >&2; exit 2 ;;
    *) if [[ -z ${MX_ARTWORK_VIDEO:-} ]]; then export MX_ARTWORK_VIDEO=${1:A}; else export MX_ARTWORK_SONG=${1:A}; fi; shift ;;
  esac
done
export PYTHONDONTWRITEBYTECODE=1
[[ -n ${MX_ARTWORK_WORK:-} ]] || export MX_ARTWORK_WORK=${${TMPDIR:-/tmp}%/}/intro-artwork
WORK=$MX_ARTWORK_WORK
OUT=${MX_ARTWORK_OUT:-$ROOT}
command -v ffmpeg >/dev/null || [[ -n ${FFMPEG:-} ]] || { echo "run_all: ffmpeg is needed (brew install ffmpeg)" >&2; exit 3; }
python3 -c 'import numpy, PIL, cv2, skimage, scipy, matplotlib' 2>/dev/null \
  || { echo "run_all: python3 needs numpy, Pillow, opencv-python, scikit-image, scipy and matplotlib" >&2; exit 3; }
[[ -e $ROOT/node_modules/puppeteer ]] || { echo "run_all: the project's node_modules are needed (npm install)" >&2; exit 3; }
mkdir -p $WORK/logs $OUT
L=$WORK/logs
: > $L/run.start
echo "results: $OUT"
echo "work:    $WORK"
echo "look:    $MX_ARTWORK_LOOK"
cd $HERE
step() { local log=$1; shift; echo "== $*"; "$@" > $L/$log 2>&1 || { echo "run_all: $* failed, see $L/$log" >&2; tail -20 $L/$log >&2; exit 1; }; }
step 01_media.out       python3 01_media.py        # A. the media where the page expects them, sha256
step 02_stand.out       python3 02_stand.py        # B. per-frame stillness of the title card
step 03_plate.out       python3 03_plate.py        # B. plate.png, standing stretch, takeoverAt
step 04_capture.out     python3 04_capture.py      # B. Chrome's frames, poster.webp, plate vs Chrome
step 05_trace.out       python3 05_trace.py        # C. wordmark.svg
step 06_trace_check.out python3 06_trace_check.py  # C. IoU and edge distances in Chrome
step 07_textures.out    python3 07_textures.py     # D. light textures
step 08_look.out        python3 08_look.py         # D. look.json: refresh (or --defaults), lettering paths, prettier
step 09_envelope.out    python3 09_envelope.py     # E. envelope.json + plot
step 11_mark.out        python3 11_mark.py         # F. mark.svg, logo.svg, gevLogo.js
step 11_mark_icons.out  python3 11_mark_icons.py   # F. web icons and the Mac icon (the project's own scripts)
step 10_previews.out    python3 10_previews.py     # D. previews of the loading light, motion clips, saved renders
step 12_measure.out     python3 12_measure.py      # D. the critic's targets, measured on the previews
step 15_finale_check.out python3 15_finale_check.py  # D. the finale's veil-in only adds light
step 13_mark_check.out  python3 13_mark_check.py   # F. ring at 16 px, mark width in the tiles
step 14_gaze.out        python3 14_gaze.py         # F. the logo still follows the pointer
step 99_verify.out      python3 99_verify.py       # every delivered file checked again
python3 hash_outputs.py $OUT > $L/hashes.txt
echo "done: see $L/99_verify.json and $L/hashes.txt"
