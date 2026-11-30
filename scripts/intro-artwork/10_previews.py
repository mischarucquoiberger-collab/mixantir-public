"""D. Previews of the loading page, rendered by headless Chrome from preview.html (the reference
compositor) with the real files (public/intro/*, src/intro/data/look.json) and the real blend modes.

Writes
  preview/look-sheet.png    p = 0 .. 1 and the finale at 1920x1080
  preview/finale-strip.png  the finale every 150 ms (one gesture, not two events)
  preview/look-crops.png    200 % crops where banding or texture edges would show
  preview/look-windows.png  p = 0.6 at 2560x1600 and 1024x640
  preview/motion-strip.png  12 frames of drift + breathing at p = 0.6 (song 0..10 s)
  preview/motion-p0.6.mp4   the same 10 s as a clip, with the song (local check only)
  preview/motion-run.mp4    the whole loading page: takeover, p 0 -> 1 in 11 s, finale, app
  preview/frames/*.png      every still at full size
  preview/fade-tint.png     the fade over the app, 1,350 to 1,800 ms, with the colour of the veil
                            over the dark app in each label
The stills in preview/frames (p0.png .. p1.png, fin-*.png at 1920x1080, env 0.7, drift t 20 s)
are the saved renders the page's look check compares with.
"""
import json
import os
import shutil
import subprocess

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from common import ENVELOPE, FFMPEG, INTRO, LOOK, SONG, WORK, render

look = json.load(open(LOOK))
env = json.load(open(ENVELOPE))
F = look['finale']
vout = F['veilDelayMs'] + F['veilInMs'] + F['holdMs']
FIN_END = vout + F['veilOutMs']
STILLS = [(f'p{p}', f'p={p}', 1920, 1080) for p in ('0', '0.2', '0.4', '0.6', '0.8', '0.9', '1')]
FIN = [('fin-swell', 'phase=finale&ms=600', 'finale 600 ms: the name returns into the point of light'),
       ('fin-bloom', f"phase=finale&ms={F['layers']['flare']['rampMs']}", f"finale {F['layers']['flare']['rampMs']} ms: flare at its height, the white grows from it"),
       ('fin-white', f"phase=finale&ms={F['veilDelayMs'] + F['veilInMs'] + F['holdMs'] // 2}", 'finale: full white'),
       ('fin-fade', f"phase=finale&ms={vout + F['veilOutMs'] // 2}&bg=globe", 'finale: half way through the fade, the app opens from the centre')]
out = f'{WORK}/preview/frames'
os.makedirs(out, exist_ok=True)
shots = [{'url': f'/scripts/preview.html?look=/data/look.json&{q}&env=0.7&t=20', 'w': w, 'h': h, 'out': f'{out}/{n}.png',
          'waitFor': 'window.__ready===true'} for n, q, w, h in STILLS]
shots += [{'url': f'/scripts/preview.html?look=/data/look.json&{q}&env=0.7&t=20', 'w': 1920, 'h': 1080, 'out': f'{out}/{n}.png',
           'waitFor': 'window.__ready===true'} for n, q, _ in FIN]
STRIP_MS = list(range(0, FIN_END + 1, 150))
shots += [{'url': f'/scripts/preview.html?look=/data/look.json&phase=finale&ms={ms}&env=0.7&t=20&bg=globe', 'w': 960, 'h': 540,
           'out': f'{WORK}/tmp/finale/f{ms:05d}.png', 'waitFor': 'window.__ready===true'} for ms in STRIP_MS]
shots += [{'url': '/scripts/preview.html?look=/data/look.json&p=0.6&env=0.7&t=20', 'w': w, 'h': h, 'out': f'{out}/win-{w}x{h}.png',
           'waitFor': 'window.__ready===true'} for w, h in ((2560, 1600), (1024, 640))]
# the plate alone, the way the page shows it at p = 0 (for the p = 0 equality check)
shots += [{'url': f'/scripts/preview.html?look=/data/look.json&p=0&env=1&t=0&wm={wm}', 'w': 1276, 'h': 720, 'out': f'{out}/p0-native-wm{wm}.png',
           'waitFor': 'window.__ready===true'} for wm in (0, 1)]
# gas-a's tile seam in the middle of the word at p = 1 (t chosen so the seam sits at x = CX)
cxw = look['wordmark']['x'] + look['wordmark']['w'] / 2
ga = next(L for L in look['layers'] if L['id'] == 'gas-a')
seam_t = ((cxw - ga['box'][0]) / ga['box'][2]) * ga['drift']['periodSec']
shots += [{'url': f'/scripts/preview.html?look=/data/look.json&p=1&env=0.7&t={seam_t:.3f}', 'w': 1920, 'h': 1080, 'out': f'{out}/seam-gas-a-centre.png',
           'waitFor': 'window.__ready===true'}]

# the fade over the app (the veil's tint)
TINT_MS = (1350, 1400, 1450, 1500, 1550, 1600, 1700, 1800)
os.makedirs(f'{WORK}/tmp/tint', exist_ok=True)
shots += [{'url': f'/scripts/preview.html?look=/data/look.json&phase=finale&ms={ms}&env=0.7&t=20&bg=globe', 'w': 960, 'h': 540,
           'out': f'{WORK}/tmp/tint/now-{ms}.png', 'waitFor': 'window.__ready===true'} for ms in TINT_MS]

# --- motion: states for two clips (30 fps, 960x540)
FPS = 30


def env_at(t):
    return env['values'][min(int(round(t * env['fps'])), len(env['values']) - 1)] / 255


p06 = [{'p': 0.6, 't': i / FPS, 'env': env_at(i / FPS)} for i in range(10 * FPS)]
run = []
T_WM, T_LOAD, T_HOLD = 0.7, 11.0, 0.5
total = T_WM + T_LOAD + T_HOLD + FIN_END / 1000 + 1.0
for i in range(int(total * FPS)):
    t = i / FPS
    st = {'t': t, 'env': env_at(t), 'bg': 'globe'}
    if t < T_WM:
        st.update(p=0, wm=t / T_WM)
    elif t < T_WM + T_LOAD:
        st.update(p=(t - T_WM) / T_LOAD)
    elif t < T_WM + T_LOAD + T_HOLD:
        st.update(p=1)
    else:
        # finale.envelope = freeze: the light stops breathing at the finale's start
        st.update(phase='finale', ms=(t - T_WM - T_LOAD - T_HOLD) * 1000, env0=env_at(T_WM + T_LOAD + T_HOLD))
    run.append(st)
for d in ('motion-p06', 'motion-run', 'finale'):
    shutil.rmtree(f'{WORK}/tmp/{d}', ignore_errors=True)
    os.makedirs(f'{WORK}/tmp/{d}', exist_ok=True)
shots += [{'url': '/scripts/preview.html?look=/data/look.json&p=0.6', 'w': 960, 'h': 540, 'waitFor': 'window.__ready===true',
           'sequence': p06, 'outPattern': f'{WORK}/tmp/motion-p06/f%05d.png'},
          {'url': '/scripts/preview.html?look=/data/look.json&p=0', 'w': 960, 'h': 540, 'waitFor': 'window.__ready===true',
           'sequence': run, 'outPattern': f'{WORK}/tmp/motion-run/f%05d.png'}]
# re-create the finale dir after the rmtree above
os.makedirs(f'{WORK}/tmp/finale', exist_ok=True)
code, stdout, stderr = render({'shots': shots}, 'preview', 900)
print('\n'.join(l for l in stdout.splitlines() if 'wrote' not in l and 'favicon' not in l)[-2000:], stderr[-1500:])

# clips: H.264, with the song under them (gain 0.6 as in look.json; the run fades it at the finale)
fin_start = T_WM + T_LOAD + T_HOLD
for name, d, dur, afilter in (
        ('motion-p0.6.mp4', 'motion-p06', 10.0, 'volume=0.6'),
        ('motion-run.mp4', 'motion-run', total, f"volume=0.6,afade=t=out:st={fin_start}:d={F['audioFadeOutMs'] / 1000}")):
    subprocess.run([FFMPEG, '-v', 'error', '-y', '-framerate', str(FPS), '-i', f'{WORK}/tmp/{d}/f%05d.png',
                    '-i', SONG, '-t', f'{dur:.3f}', '-map', '0:v', '-map', '1:a', '-af', afilter,
                    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '16', '-preset', 'slow',
                    '-c:a', 'aac', '-b:a', '160k', '-shortest', f'{WORK}/preview/{name}'], check=True)
shutil.rmtree(f'{WORK}/tmp/motion-run', ignore_errors=True)   # in the clip now (12_measure.py reads motion-p06)

try:
    font = ImageFont.truetype('/System/Library/Fonts/Helvetica.ttc', 26)
except OSError:
    font = ImageFont.load_default()


def label(im, text):
    d = ImageDraw.Draw(im)
    d.rectangle([0, 0, im.width, 40], fill=(24, 24, 28))
    d.text((12, 8), text, fill=(235, 235, 235), font=font)
    return im


def sheet(items, cols, cell_w, name, title):
    cells = []
    for path, text in items:
        im = Image.open(path).convert('RGB')
        im = im.resize((cell_w, round(im.height * cell_w / im.width)), Image.LANCZOS)
        canvas = Image.new('RGB', (cell_w, im.height + 40), (24, 24, 28))
        canvas.paste(im, (0, 40))
        cells.append(label(canvas, text))
    rows = [cells[i:i + cols] for i in range(0, len(cells), cols)]
    W = cols * cell_w + (cols + 1) * 8
    H = sum(max(c.height for c in row) for row in rows) + (len(rows) + 1) * 8 + 50
    S = Image.new('RGB', (W, H), (12, 12, 14))
    ImageDraw.Draw(S).text((10, 12), title, fill=(255, 255, 255), font=font)
    y = 58
    for row in rows:
        x = 8
        for c in row:
            S.paste(c, (x, y))
            x += cell_w + 8
        y += max(c.height for c in row) + 8
    S.save(f'{WORK}/preview/{name}', optimize=True)
    return S


sheet([(f'{out}/{n}.png', f'loading p = {t[2:]}') for n, t, _, _ in STILLS] +
      [(f'{out}/{n}.png', t) for n, _, t in FIN], 2, 960, 'look-sheet.png',
      'The loading light, 1920x1080 window, headless Chrome + look.json (env 0.7, drift t = 20 s)')
sheet([(f'{WORK}/tmp/finale/f{ms:05d}.png', f'finale {ms} ms') for ms in STRIP_MS], 4, 480, 'finale-strip.png',
      'The finale every 150 ms (960x540 window, app = a dark globe-like picture)')
sheet([(f'{out}/win-2560x1600.png', 'p = 0.6 in a 2560x1600 window'), (f'{out}/win-1024x640.png', 'p = 0.6 in a 1024x640 window')],
      2, 960, 'look-windows.png', 'Window shapes: the frame covers the window; the lettering stays where the video put it')
strip = [(f'{WORK}/tmp/motion-p06/f{i * 25:05d}.png', f't = {i * 25 / FPS:.2f} s, env {p06[i * 25]["env"]:.2f}') for i in range(12)]
sheet(strip, 4, 480, 'motion-strip.png', 'p = 0.6: drift and breathing over 10 s (song time = t), every 25th frame of motion-p0.6.mp4')

# 200 % crops: dark gradient edges of the ember and the gas mask, the streak tip, the light over the letters
crops = []
for n, box, text in (('p0.8', (40, 330, 520, 600), 'p 0.8: ember and gas fading into black, left'),
                     ('p1', (1400, 300, 1880, 570), 'p 1: gas mask edge and streak wing, right'),
                     ('p0.9', (560, 470, 1040, 610), 'p 0.9: the letters, the light between them, the through-line'),
                     ('p1', (1120, 470, 1600, 610), 'p 1: the R, where the right streak wing leaves the word'),
                     ('p0.4', (1500, 480, 1920, 640), 'p 0.4: streak tip in the dark'),
                     ('p1', (0, 0, 480, 270), 'p 1: top-left corner (must stay black)'),
                     ('win-1024x640', (0, 220, 300, 420), 'p 0.6 small window: left edge'),
                     ('seam-gas-a-centre', (720, 380, 1200, 520), "p 1: gas-a's tile seam placed in the middle of the word")):
    im = Image.open(f'{out}/{n}.png').convert('RGB').crop(box)
    im = im.resize((im.width * 2, im.height * 2), Image.NEAREST)
    path = f'{WORK}/tmp/crop-{len(crops)}.png'
    im.save(path)
    crops.append((path, text))
sheet(crops, 2, 960, 'look-crops.png', '200 % crops (nearest neighbour) where banding or texture edges would show')

# the fade over the app; samples where the veil lies over the app's dark background (x 60, y 300)
# and over the globe's edge (x 300, y 330), 960x540 window
tint_rows = {}
cells = []
for ms in TINT_MS:
    path = f'{WORK}/tmp/tint/now-{ms}.png'
    a = np.asarray(Image.open(path).convert('RGB')).astype(int)
    smp = {k: '#%02x%02x%02x' % tuple(int(v) for v in a[y - 3:y + 4, x - 3:x + 4].reshape(-1, 3).mean(0))
           for k, (x, y) in (('appBackground', (60, 300)), ('globeEdge', (300, 330)), ('corner', (20, 20)))}
    tint_rows[str(ms)] = smp
    cells.append((path, f"{ms} ms: {smp['appBackground']} over the dark app"))
tint = look['finale']['veilOut'].get('tint', [[0, '#ffffff']])
sheet(cells, 2, 640, 'fade-tint.png', f"The fade over the app (veil tint {tint[-1][1]}); label = colour over the dark app")

# p = 0 equality: the page at p = 0 (1276x720 window, scale 1) against plate.png
b = np.asarray(Image.open(f'{INTRO}/plate.png').convert('RGB')).astype(int)
res = {}
for wm in (0, 1):
    a = np.asarray(Image.open(f'{out}/p0-native-wm{wm}.png').convert('RGB')).astype(int)
    d = np.abs(a - b)
    res[f'p0VsPlate_wordmark{wm}'] = {'meanAbs': round(float(d.mean()), 4), 'max': int(d.max()), 'pixelsDiffering': int((d.max(-1) > 0).sum()),
                                      'pixelsDarker': int(((a - b).min(-1) < 0).sum())}
res['seamT'] = round(seam_t, 3)
res['fadeTint'] = tint_rows
res['clips'] = {n: os.path.getsize(f'{WORK}/preview/{n}') for n in ('motion-p0.6.mp4', 'motion-run.mp4')}
json.dump(res, open(f'{WORK}/logs/10_previews.json', 'w'), indent=1)
print(json.dumps(res, indent=1))
