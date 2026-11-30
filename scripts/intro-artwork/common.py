"""Shared paths and helpers for the opening's artwork generators (scripts/intro-artwork).

Every path is relative to the project, found from this file's place (two folders up). The
environment can move the inputs, the results and the work folder (run_all.sh sets these from
its options; a single step can be run with the same variables):

  MX_ARTWORK_VIDEO  the opening video   (default public/intro/media/intro.mp4)
  MX_ARTWORK_SONG   the loading song    (default public/intro/media/loading.mp3)
  MX_ARTWORK_OUT    the folder the results are written into, laid out like the project
                    (default: the project itself). Point it at a scratch folder to compare a
                    run with the files in the project without touching them.
  MX_ARTWORK_WORK   frames, logs, previews and other intermediate files
                    (default: intro-artwork in the system's temporary folder)
  MX_ARTWORK_LOOK   how 08_look.py treats an existing look table: 'refresh' (default: only
                    what is measured is renewed) or 'defaults' (the artwork's full defaults)
  FFMPEG            the ffmpeg program (default: ffmpeg on the PATH)
"""
import json
import os
import shutil
import subprocess
import tempfile

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
OUT = os.path.abspath(os.environ.get('MX_ARTWORK_OUT') or ROOT)
WORK = os.path.abspath(os.environ.get('MX_ARTWORK_WORK') or os.path.join(tempfile.gettempdir(), 'intro-artwork'))
VIDEO = os.path.abspath(os.environ.get('MX_ARTWORK_VIDEO') or os.path.join(ROOT, 'public', 'intro', 'media', 'intro.mp4'))
SONG = os.path.abspath(os.environ.get('MX_ARTWORK_SONG') or os.path.join(ROOT, 'public', 'intro', 'media', 'loading.mp3'))
LOOK_MODE = os.environ.get('MX_ARTWORK_LOOK') or 'refresh'
FFMPEG = os.environ.get('FFMPEG') or shutil.which('ffmpeg') or 'ffmpeg'
FFPROBE = os.path.join(os.path.dirname(FFMPEG), 'ffprobe') if os.path.isabs(FFMPEG) else (shutil.which('ffprobe') or 'ffprobe')

FW, FH, FPS = 1276, 720, 30
PUBLIC = os.path.join(OUT, 'public')
INTRO = os.path.join(PUBLIC, 'intro')          # textures, plate, poster
MEDIA = os.path.join(INTRO, 'media')           # byte copies of the two media files
BRAND = os.path.join(PUBLIC, 'brand')          # wordmark.svg, mark.svg
DATA = os.path.join(OUT, 'src', 'intro', 'data')   # look.json, envelope.json
LOOK = os.path.join(DATA, 'look.json')
LOGO = os.path.join(PUBLIC, 'logo.svg')
STORIES_LOGO = os.path.join(OUT, 'src', 'stories', 'gevLogo.js')
ICONS = os.path.join(PUBLIC, 'icons')
MAC_BUILD = os.path.join(OUT, 'desktop', 'build')
ENVELOPE = os.path.join(DATA, 'envelope.json')

for _sub in ('logs', 'frames', 'preview', 'tmp'):
    os.makedirs(os.path.join(WORK, _sub), exist_ok=True)

# Roots of the little static server in render.mjs: the result folders, the work folder and
# these scripts (preview.html, frame.html and the check pages are served from here).
ROOTS = {'/tree/': PUBLIC, '/data/': DATA, '/work/': WORK, '/scripts/': HERE, '/src/': os.path.join(ROOT, 'src')}
PREVIEW = '/scripts/preview.html'
LOOK_URL = '/data/look.json'


def preview_url(query=''):
    """The reference compositor with the look table of this run (it lives outside public/)."""
    return f'{PREVIEW}?{query}{"&" if query else ""}look={LOOK_URL}'


def need(path, what):
    if not os.path.exists(path):
        raise SystemExit(f'missing {what}: {path}')
    return path


def decode_ffmpeg(first, count):
    """Frames [first, first+count) as uint8 RGB (BT.709 matrix, limited->full).

    These are the coded values. Chrome on macOS shows BT.709 video through a
    pure gamma 1.961 transfer (Apple's convention) converted to sRGB, so for
    anything that must match the page, use chrome_tone() on top or capture
    frames with headless Chrome (04_capture.py)."""
    vf = (f"select='between(n\\,{first}\\,{first + count - 1})',"
          'scale=in_color_matrix=bt709:in_range=tv:out_range=pc:'
          'flags=accurate_rnd+full_chroma_int+bicubic,format=rgb24')
    raw = subprocess.run(
        [FFMPEG, '-v', 'error', '-i', need(VIDEO, 'video'), '-vf', vf, '-fps_mode', 'passthrough',
         '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
        check=True, capture_output=True).stdout
    frames = np.frombuffer(raw, np.uint8).reshape(-1, FH, FW, 3)
    assert len(frames) == count, (len(frames), count)
    return frames


def media_duration(path):
    """The container's duration in seconds (ffprobe), rounded to microseconds."""
    r = subprocess.run([FFPROBE, '-v', 'error', '-show_entries', 'format=duration', '-of', 'json', need(path, 'media file')],
                       check=True, capture_output=True, text=True)
    return round(float(json.loads(r.stdout)['format']['duration']), 6)


def srgb_encode(lin):
    lin = np.clip(lin, 0, 1)
    return np.where(lin <= 0.0031308, 12.92 * lin, 1.055 * np.power(lin, 1 / 2.4) - 0.055)


def srgb_decode(v):
    v = np.clip(v, 0, 1)
    return np.where(v <= 0.04045, v / 12.92, np.power((v + 0.055) / 1.055, 2.4))


def chrome_tone(rgb_u8):
    """Coded BT.709 values -> what Chrome on macOS displays (sRGB), as float 0..255."""
    v = rgb_u8.astype(np.float64) / 255.0
    return 255.0 * srgb_encode(np.power(v, 1.961))


def save_json(path, obj):
    with open(path, 'w') as f:
        json.dump(obj, f, indent=2)
        f.write('\n')


def prettier(mode, *paths):
    """The project's own prettier with the project's settings, also for files outside it."""
    tool = need(os.path.join(ROOT, 'node_modules', '.bin', 'prettier'), "the project's prettier (npm install)")
    r = subprocess.run(['perl', '-e', 'alarm shift; exec @ARGV', '120', tool, '--config',
                        os.path.join(ROOT, '.prettierrc.json'), mode, *paths],
                       cwd=ROOT, capture_output=True, text=True)
    if mode == '--write' and r.returncode != 0:
        raise RuntimeError(r.stdout + r.stderr)
    return r


def prettier_write(*paths):
    """Format files the way the project's prettier wants them."""
    return prettier('--write', *paths).stdout.strip()


def render(jobs, name, limit=600):
    """Runs render.mjs (headless Chrome, muted) on a job list; returns (returncode, stdout, stderr)."""
    jobs = dict(jobs)
    jobs.setdefault('roots', ROOTS)
    path = os.path.join(WORK, 'tmp', f'{name}-jobs.json')
    with open(path, 'w') as f:
        json.dump(jobs, f)
    r = subprocess.run(['perl', '-e', 'alarm shift; exec @ARGV', str(limit), 'node', os.path.join(HERE, 'render.mjs'), path],
                       cwd=ROOT, capture_output=True, text=True)
    return r.returncode, r.stdout, r.stderr
