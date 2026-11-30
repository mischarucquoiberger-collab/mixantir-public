"""D. The finale's veil-in, checked the way the critic asked (round 2, must-change 1).

The page at 1920x1080 in headless Chrome (preview.html, real look.json and textures), every video
frame (1000/30 ms) from 600 ms (the veil-in starts) to full white. In the word's box (frame x 372
to 907, y 320 to 400) no pixel may get darker than in the frame before by more than 2 levels.
Two runs:
  static : drift time t and the envelope held still (only the finale itself moves)
  live   : as the page runs it: t advances with the clock (the gas keeps drifting), the
           envelope is frozen at the finale's start (finale.envelope = freeze)
Writes logs/15_finale_check.json, preview/finale-check.png (633 to 833 ms every 33 ms at full
size, cropped to the word; left the live run, right the static one) and preview/frames/finale/*.png.

Round 4 (critic, round 3): the brown haze. On every frame from 600 ms to full white, over the
WHOLE 1920x1080 frame, the share of pixels that are brown by the critic's rule (R 40 to 170, G/R
0.5 to 0.85, B/R under 0.55; target under 2 % in every frame, 0 or near 0 at 733 to 900 ms), and
the dim warm pixels (8 <= R < 170 with G/R > 0.3; critic: none outside the white ellipse),
split by the flare's own lens value there (inside its orange skirt, lens >= 0.3, or outside),
and preview/finale-brown.png (733 to 933 ms, whole frames, with the share in each label).
(The artwork's rounds compared these with round 2's veil and round 3's flare; those snapshots
are not part of the project, so the comparison runs are gone.)
"""
import json
import os

import numpy as np
from PIL import Image, ImageDraw, ImageFont

from common import LOOK, WORK, render

look = json.load(open(LOOK))
F = look['finale']
S = max(1920 / 1276, 1080 / 720)
OX, OY = (1920 - 1276 * S) / 2, (1080 - 720 * S) / 2
BX0, BX1 = int(np.floor(OX + 372 * S)), int(np.ceil(OX + 907 * S))
BY0, BY1 = int(np.floor(OY + 320 * S)), int(np.ceil(OY + 400 * S))
white_ms = F['veilDelayMs'] + F['veilInMs']
MS = [600 + k * 1000 / 30 for k in range(int((white_ms - 600) * 30 / 1000) + 2)]   # 600 .. 1133 ms
OUT = f'{WORK}/preview/frames/finale'
os.makedirs(OUT, exist_ok=True)
T0, ENV0 = 20.0, 0.7
runs = {
    'static': [{'phase': 'finale', 'ms': ms, 't': T0, 'env': ENV0, 'env0': ENV0} for ms in MS],
    'live': [{'phase': 'finale', 'ms': ms, 't': T0 + ms / 1000, 'env': ENV0, 'env0': ENV0} for ms in MS],
}
URLS = {'static': '/scripts/preview.html?p=1&look=/data/look.json', 'live': '/scripts/preview.html?p=1&look=/data/look.json'}
shots = []
for name, seq in runs.items():
    shots.append({'url': URLS[name], 'w': 1920, 'h': 1080, 'waitFor': 'window.__ready===true', 'sequence': seq,
                  'outPattern': f'{OUT}/{name}-%05d.png'})
code, stdout, stderr = render({'shots': shots}, 'finale-check', 600)
print('\n'.join(l for l in stdout.splitlines() if 'favicon' not in l)[-1500:], stderr[-800:])


def frame(name, i):
    return np.asarray(Image.open(f'{OUT}/{name}-{i:05d}.png').convert('RGB')).astype(int)


res = {'wordBoxScreen': [BX0, BY0, BX1, BY1], 'msChecked': [round(m, 1) for m in MS], 'tolerance': 2}
for name in runs:
    pairs = []
    prev = frame(name, 0)[BY0:BY1, BX0:BX1]
    for i in range(1, len(MS)):
        cur = frame(name, i)[BY0:BY1, BX0:BX1]
        drop = (prev - cur).max(-1)                      # largest per-channel darkening per pixel
        lum_prev = prev @ [0.2126, 0.7152, 0.0722]
        lum_cur = cur @ [0.2126, 0.7152, 0.0722]
        pairs.append({'ms': round(MS[i], 1), 'maxDrop': int(drop.max()), 'pixelsDarkerThan2': int((drop > 2).sum()),
                      'maxLumaDrop': round(float((lum_prev - lum_cur).max()), 1),
                      'meanRGB': [round(float(v), 1) for v in cur.reshape(-1, 3).mean(0)]})
        prev = cur
    res[name] = {'pairs': pairs, 'worstDrop': max(p['maxDrop'] for p in pairs),
                 'pixelsDarkerThan2Total': sum(p['pixelsDarkerThan2'] for p in pairs),
                 'pass': all(p['maxDrop'] <= 2 for p in pairs)}
    last = frame(name, len(MS) - 1)
    res[name]['whiteAtEnd'] = {'ms': round(MS[-1], 1), 'min': int(last.min())}


# --- round 4: brown haze and dim warm light over the whole frame, every frame
flare = next(L for L in look['layers'] if L['id'] == 'flare')
FL = F['layers']['flare']
fbx, fby, fbw, fbh = flare['box']
fcx, fcy = fbx + fbw / 2, fby + fbh / 2
YY, XX = np.mgrid[0:1080, 0:1920].astype(np.float32)
XF, YF = (XX + 0.5 - OX) / S, (YY + 0.5 - OY) / S          # window px -> frame px


def lens_at(ms):
    """The flare's lens value (07_textures.py: sigma 240 x 46 texture-frame px) at every window
    pixel at this moment of the finale (its scale ramps 1 -> 2.4 over its own rampMs, easeIn)."""
    u = min(ms / FL['rampMs'], 1) ** 2
    sc = 1 + (FL['scale'] - 1) * u
    dx, dy = (XF - fcx) / sc * (2000.0 / fbw), (YF - fcy) / sc * (750.0 / fbh)
    return np.exp(-0.5 * ((dx / 240.0) ** 2 + (dy / 46.0) ** 2))


VI = F['veilIn']
VCX, VCY = OX + VI['centre'][0] * S, OY + VI['centre'][1] * S
VD = max(np.hypot((X - VCX) / VI['aspect'], Y - VCY) for X, Y in ((0, 0), (1920, 0), (0, 1080), (1920, 1080)))


def veil_ellipse(ms):
    """Window pixels inside the veil-in's ellipse (its white part and rim) at this moment."""
    if ms < F['veilDelayMs']:
        return np.zeros(XX.shape, bool)
    x = min((ms - F['veilDelayMs']) / F['veilInMs'], 1)
    R = max(x * x * (1 + VI['softness']) * VD, 1e-3)
    return ((XX + 0.5 - VCX) / (VI['aspect'] * R)) ** 2 + ((YY + 0.5 - VCY) / R) ** 2 <= 1


def colour_stats(a, lens, ms):
    R, G, B = a[..., 0].astype(np.float32), a[..., 1].astype(np.float32), a[..., 2].astype(np.float32)
    Rs = np.maximum(R, 1)
    brown = (R >= 40) & (R <= 170) & (G / Rs >= 0.5) & (G / Rs <= 0.85) & (B / Rs < 0.55)
    warm = (R >= 8) & (R < 170) & (G / Rs > 0.3)
    skirt = lens >= 0.3
    rim = veil_ellipse(ms)
    rest = warm & ~skirt & ~rim
    return {'brownPct': round(100 * float(brown.mean()), 3),
            'dimWarmPct': round(100 * float(warm.mean()), 3),
            'dimWarmOutsideLensSkirt': int((warm & ~skirt).sum()),
            'dimWarmInVeilEllipseOutsideSkirt': int((warm & ~skirt & rim).sum()),
            'dimWarmOutsideSkirtAndVeil': int(rest.sum()),
            'dimWarmMaxGoverR': round(float((G / Rs)[warm].max()), 3) if warm.any() else None,
            'dimWarmMaxGoverROutsideSkirt': round(float((G / Rs)[warm & ~skirt].max()), 3) if (warm & ~skirt).any() else None,
            'dimWarmMaxGoverROutsideSkirtAndVeil': round(float((G / Rs)[rest].max()), 3) if rest.any() else None,
            'dimWarmLensRangeOutsideSkirtAndVeil': [round(float(lens[rest].min()), 3), round(float(lens[rest].max()), 3)] if rest.any() else None,
            'top': '#%02x%02x%02x' % tuple(int(v) for v in a[20, 960]),
            'bottom': '#%02x%02x%02x' % tuple(int(v) for v in a[1060, 960]),
            'side': '#%02x%02x%02x' % tuple(int(v) for v in a[540, 40])}


for name in ('live', 'static'):
    rows = []
    for i, ms in enumerate(MS):
        st = colour_stats(frame(name, i), lens_at(ms), ms)
        st['ms'] = round(ms, 1)
        rows.append(st)
    res[name]['colour'] = rows
    res[name]['brownMaxPct'] = max(r['brownPct'] for r in rows)
    res[name]['brownUnder2PctEveryFrame'] = all(r['brownPct'] < 2 for r in rows)
    res[name]['dimWarmOutsideLensSkirtTotal'] = sum(r['dimWarmOutsideLensSkirt'] for r in rows)
    res[name]['dimWarmOutsideSkirtAndVeilMaxPerFrame'] = max(r['dimWarmOutsideSkirtAndVeil'] for r in rows)

json.dump(res, open(f'{WORK}/logs/15_finale_check.json', 'w'), indent=1)
for name in runs:
    print(name, 'pass' if res[name]['pass'] else 'FAIL', 'worst drop', res[name]['worstDrop'],
          'pixels >2:', res[name]['pixelsDarkerThan2Total'], 'white at end min', res[name]['whiteAtEnd'])
for name in ('live', 'static'):
    print(name, 'brown % per frame:', ' '.join(f"{r['ms']:.0f}:{r['brownPct']}" for r in res[name]['colour']))
    print('   dim warm % per frame:', ' '.join(f"{r['ms']:.0f}:{r['dimWarmPct']}" for r in res[name]['colour']),
          '| outside the lens skirt:', res[name]['dimWarmOutsideLensSkirtTotal'],
          '| outside skirt and veil ellipse, per frame:', ' '.join(str(r['dimWarmOutsideSkirtAndVeil']) for r in res[name]['colour']))

# the strip: 633 .. 833 ms every 33 ms at full size, cropped to the word (960 x 280 screen px)
try:
    font = ImageFont.truetype('/System/Library/Fonts/Helvetica.ttc', 22)
except OSError:
    font = ImageFont.load_default()
CW, CH = 960, 280
cx0, cy0 = 960 - CW // 2, int(OY + look['wordmark']['y'] * S + look['wordmark']['h'] * S / 2) - CH // 2
idx = [i for i, m in enumerate(MS) if 630 <= m <= 836]
sheet = Image.new('RGB', (2 * CW + 24, 60 + len(idx) * (CH + 36)), (14, 14, 16))
d = ImageDraw.Draw(sheet)
d.text((8, 10), 'Finale 633 to 833 ms, every frame at 30 fps, full size (1920x1080 window, crop around the word)', fill=(255, 255, 255), font=font)
d.text((8, 34), 'left: live run (the gas drifts on)      right: static run (drift and breathing held still)', fill=(200, 200, 200), font=font)
for row, i in enumerate(idx):
    y = 60 + row * (CH + 36)
    for col, name in enumerate(('live', 'static')):
        im = Image.open(f'{OUT}/{name}-{i:05d}.png').convert('RGB').crop((cx0, cy0, cx0 + CW, cy0 + CH))
        sheet.paste(im, (8 + col * (CW + 8), y + 28))
        d.text((8 + col * (CW + 8), y + 4), f"{MS[i]:.0f} ms  {name}", fill=(235, 235, 235), font=font)
sheet.save(f'{WORK}/preview/finale-check.png', optimize=True)

# the brown haze (whole frames, 733 to 933 ms, two per row), with the measured share
idx = [i for i, m in enumerate(MS) if 730 <= m <= 936]
TW, TH = 800, 450
rows_n = (len(idx) + 1) // 2
sheet = Image.new('RGB', (2 * TW + 24, 70 + rows_n * (TH + 36)), (14, 14, 16))
d = ImageDraw.Draw(sheet)
d.text((8, 10), 'Finale 733 to 933 ms, whole 1920x1080 frames (live timing). Brown = R 40..170, G/R 0.5..0.85, B/R < 0.55 (critic, round 3)', fill=(255, 255, 255), font=font)
d.text((8, 36), 'live run, the flare with its red dim light', fill=(200, 200, 200), font=font)
for k, i in enumerate(idx):
    y = 70 + (k // 2) * (TH + 36)
    col = k % 2
    im = Image.open(f'{OUT}/live-{i:05d}.png').convert('RGB').resize((TW, TH), Image.LANCZOS)
    sheet.paste(im, (8 + col * (TW + 8), y + 28))
    c = res['live']['colour'][i]
    d.text((8 + col * (TW + 8), y + 4), f"{MS[i]:.0f} ms:  brown {c['brownPct']:.2f} %  top {c['top']}  bottom {c['bottom']}",
           fill=(235, 235, 235), font=font)
sheet.save(f'{WORK}/preview/finale-brown.png', optimize=True)
