# The opening's artwork generator

These scripts make every picture and data file of the opening (the video, then the lettering,
then the loading page with its light) from the two media files: the owner's opening video and
the loading song. They were written for the first version of the artwork and are kept here so
that a new video, a new song or a change of the look can be made again the same way.

```sh
zsh scripts/intro-artwork/run_all.sh                    # refresh, from public/intro/media/
zsh scripts/intro-artwork/run_all.sh new.mp4 new.mp3    # other media (copied into public/intro/media/)
zsh scripts/intro-artwork/run_all.sh --defaults new.mp4 # a new video: the look table's full defaults
zsh scripts/intro-artwork/run_all.sh --out /tmp/check   # write into another folder, laid out like the project
```

Options: `--out <folder>` writes the results there instead of into the project (a look table
already there is the one that is refreshed), `--work <folder>` puts the frames, logs and
previews there (default: `intro-artwork` in the system's temporary folder). Every step reads
the same settings from the environment (`MX_ARTWORK_VIDEO`, `MX_ARTWORK_SONG`,
`MX_ARTWORK_OUT`, `MX_ARTWORK_WORK`, `MX_ARTWORK_LOOK`, `FFMPEG`; see `common.py`), so one
step can be run alone: `python3 scripts/intro-artwork/10_previews.py`.

## What must be installed

- python3 with numpy, Pillow, opencv-python, scikit-image, scipy and matplotlib;
- ffmpeg (with ffprobe) on the PATH, or `FFMPEG=/path/to/ffmpeg`;
- the project's own `node_modules` (puppeteer drives a headless, muted Chrome; sharp draws the
  icons; prettier formats the JSON files). No dev server and no network are needed.

## How long, how much room

About 3 minutes on an M-series Mac (164 s measured with other work on the machine). The work
folder grows to about 300 MB during the run (frames of the title card, the motion clips' single
frames, the finale's frames, plus the 18 MB of media when the results go elsewhere); the clips'
single frames are removed as soon as they are measured, and about 110 MB stay (`preview/`,
`frames/`). Delete the work folder when you are done; keep `preview/` if you want the pictures.

## What each step makes

| step                                                                    | makes                                                                                                                                                                  |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `01_media.py`                                                           | the media at `public/intro/media/intro.mp4` and `loading.mp3` (byte copies when the inputs are other files; sha256 checked); git ignores them                          |
| `02_stand.py`                                                           | how still the title card stands, frame by frame (work folder)                                                                                                          |
| `03_plate.py`                                                           | `public/intro/plate.png` (the standing lettering) and the takeover time                                                                                                |
| `04_capture.py`                                                         | `public/intro/poster.webp` (frame 0 as Chrome shows it) and the plate checked against Chrome's frames                                                                  |
| `05_trace.py`                                                           | `public/brand/wordmark.svg` (the lettering traced from the plate)                                                                                                      |
| `06_trace_check.py`                                                     | how well the traced lettering lies on the video's, in Chrome                                                                                                           |
| `07_textures.py`                                                        | the light textures `public/intro/*.webp` and `grain.png`, and their boxes                                                                                              |
| `08_look.py`                                                            | the look table `src/intro/data/look.json` (see below), formatted by prettier                                                                                           |
| `09_envelope.py`                                                        | the song's loudness curve `src/intro/data/envelope.json`                                                                                                               |
| `11_mark.py`                                                            | the mark: `public/brand/mark.svg`, `public/logo.svg`, `src/stories/gevLogo.js`                                                                                         |
| `11_mark_icons.py`                                                      | the web icons `public/icons/*.png` and the Mac icon `desktop/build/icon.icns` (it runs the project's `scripts/generate-icons.mjs` and `desktop/scripts/make-icon.mjs`) |
| `10_previews.py`                                                        | pictures of the loading page and the finale, two motion clips, and the saved renders in `preview/frames/`                                                              |
| `12_measure.py`, `15_finale_check.py`, `13_mark_check.py`, `14_gaze.py` | the design critics' targets measured on those pictures; the mark at small sizes and in the icons; the logo still follows the pointer                                   |
| `99_verify.py`                                                          | every delivered file checked again; `logs/99_verify.json`                                                                                                              |

`hash_outputs.py` lists the delivered files with their sha256; `hash_outputs.py --compare
<folder>` compares a run written with `--out <folder>` with the files in the project (every
file byte for byte, the look table as data).

## The look table is where the look's numbers live

`src/intro/data/look.json` was tuned by hand after the artwork's last full run, and other parts
of the project keep their own numbers in it (the whole `song` block). So `08_look.py` never
replaces it by default:

- **refresh** (the default when a table exists) renews only what is measured from the video
  and the artwork: the frame, the lettering's box, cap line, baseline, letter columns, viewBox
  and paths, the takeover time and frame, the video's and the song's lengths and the video's
  fade, and the box, origin and tile of every layer the artwork makes. Every other key and
  number stays as it is, and the step prints each value it changed. A layer that was moved by
  hand goes back to its measured box: move it in `07_textures.py` instead.
- **`--defaults`** (for a new video, and when there is no table) writes the artwork's full
  defaults from `08_look.py`. Keys this step never writes, the `song` block and its notes,
  are carried over from an existing table.

The lettering's paths (`wordmark.viewBox` and `wordmark.paths`, from `public/brand/wordmark.svg`)
are put into the look table by this step: the page draws the lettering inline from them.

A new song also needs `node scripts/make-intro-song-data.mjs` (the song's data for the letters'
lights, `src/intro/data/song.json`); see docs/INTRO.md.

## The reference page

`preview.html` draws the loading page exactly as the look table says (the artwork's reference
compositor). It takes `?p=0..1&env=0..1&t=<s>&phase=loading|finale&ms=<ms>&intro=<prefix of the
textures>&look=<address of the look table>`. The generator serves it with the results of the
run; the page's look check in `scripts/qa-intro.mjs` loads the same file with its own `intro`
and `look` addresses and compares the real page with it.

It also draws the side lights (the two red lights at the window's left and right edges, `sides`
in the look table), with the arithmetic of `src/intro/look.js` itself when the page can import
it (`&lookjs=<address>`, default `/src/intro/look.js`) and with a copy of it when it cannot;
`window.__sidesFrom` says which (`look.js` or `copy`). The `sides` check in
`scripts/qa-intro.mjs` measures them on this page.

## Tests

`PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/intro-artwork/tests`: the
look table's refresh and defaults, and the rules of this folder (no path of one machine, no
name of a job's working folders, the product's name only where a person reads it).
