"""B. Frames as Chrome shows them, the poster, and the plate check against Chrome.

Captures frames with headless Chrome (render.mjs + frame.html: the real <video>
element playing public/intro/media/intro.mp4, sRGB output), writes public/intro/poster.webp (frame 0, lossless) and
checks it pixel for pixel; compares the plate with Chrome's frames around the
takeover. Log: logs/04_capture.json.
"""
import json

import numpy as np
from PIL import Image

from common import INTRO, WORK, chrome_tone, decode_ffmpeg, render, save_json

FRAMES = [0, 712, 713, 714, 715, 716, 717, 718, 724]
out_dir = f'{WORK}/frames/chrome'
jobs = {'shots': [{'url': f'/scripts/frame.html?n={n}', 'w': 1276, 'h': 720,
                   'out': f'{out_dir}/f{n:04d}.png', 'waitFor': 'window.__ready===true',
                   'result': 'window.__info'} for n in FRAMES]}
code, stdout, stderr = render(jobs, 'capture', 300)
print(stdout[-3000:], stderr[-2000:])
if code:
    raise SystemExit('the frame capture failed')

def chrome(n):
    return np.asarray(Image.open(f'{out_dir}/f{n:04d}.png').convert('RGB'))

result = {}
# Poster: frame 0 as Chrome shows it, lossless WebP, checked by decoding it back.
f0 = chrome(0)
Image.fromarray(f0).save(f'{INTRO}/poster.webp', lossless=True, quality=100, method=6, exact=True)
back = np.asarray(Image.open(f'{INTRO}/poster.webp').convert('RGB'))
model = np.rint(chrome_tone(decode_ffmpeg(0, 1)[0]))
plain = decode_ffmpeg(0, 1)[0].astype(float)
result['poster'] = {
    'size': list(back.shape), 'identicalToChromeFrame0': bool((back == f0).all()),
    'vsModel': {'meanAbs': round(float(np.abs(model - f0).mean()), 4), 'max': int(np.abs(model - f0).max())},
    'vsPlainFfmpegDecode': {'meanAbs': round(float(np.abs(plain - f0).mean()), 4), 'max': int(np.abs(plain - f0).max())},
}
plate = np.asarray(Image.open(f'{INTRO}/plate.png').convert('RGB')).astype(float)
rows = []
for n in FRAMES[1:]:
    d = np.abs(chrome(n).astype(float) - plate)
    rows.append({'frame': n, 'time': round(n / 30, 4), 'meanAbs': round(float(d.mean()), 4),
                 'meanAbsGlow': round(float(d[270:450, 230:1050].mean()), 4), 'max': int(d.max()),
                 'p99_9Glow': round(float(np.percentile(d[270:450, 230:1050], 99.9)), 1)})
result['plateVsChromeFrames'] = rows
save_json(f'{WORK}/logs/04_capture.json', result)
print(json.dumps(result, indent=1))
