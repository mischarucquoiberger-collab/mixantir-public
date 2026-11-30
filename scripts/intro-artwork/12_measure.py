"""Measures the rendered previews (preview/frames/*.png, 1920x1080, headless Chrome) against the
design critic's round-1 targets. Writes logs/12_measure.json and prints a short table.

Screen mapping at 1920x1080: frame scale s = max(1920/1276, 1080/720) = 1.50470, x offset 0,
y offset (1080 - 720 s) / 2 = -1.69 px.

Targets (critic, round 1):
  clipped red (R >= 254, letters excluded)      <= 4 % of the frame at p 0.9, <= 7 % at p 1
  frame side edges at mid height                 R <= 70 at p 1 (gas and ember body; the streak
                                                 line crosses the frame by design, reported apart)
  streak line in the gaps between letters        <= (255,170,120) at p 0.9, <= (255,200,150) at p 1
  gaps between letters off the line (14 px)      G/R 0.35..0.5, B/R <= 0.25
  brown wisps at p 0.2..0.4                      G <= 0.3 R where R < 120
  wisps outside x 250..1030 (frame)              <= ~60 levels above their surround
  growth                                         monotonic, visible per fifth
Round 3 (critic, round 2):
  the heat's top edge                            the largest rise of red over 10 px going down
                                                 towards the upper lobe, averaged over the
                                                 central 500 screen px (round 2: 55 levels)
  the side colour in the finale                  median colour at the window's sides (900 ms)
  breathing depth (motion-p0.6 frames)           mean red near the name and in the band on a
                                                 hit, between hits and in the silent gap
"""
import json
import shutil

import cv2
import numpy as np
from PIL import Image

from common import BRAND, ENVELOPE, LOOK, WORK
from svgpath import parse, svg_paths

look = json.load(open(LOOK))
wm = look['wordmark']
S = max(1920 / 1276, 1080 / 720)
OX, OY = (1920 - 1276 * S) / 2, (1080 - 720 * S) / 2
CX = wm['x'] + wm['w'] / 2
CY = wm['y'] + wm['h'] / 2
FR = f'{WORK}/preview/frames'


def sx(x):
    return OX + x * S


def sy(y):
    return OY + y * S


# letters at screen scale, dilated by 3 px ("letters excluded")
svg = open(f'{BRAND}/wordmark.svg').read()
mask = np.zeros((1080 * 4, 1920 * 4), np.uint8)
for d in svg_paths(svg):
    pts = [(((p + [wm['x'], wm['y']]) * S + [OX, OY]) * 4 * 16).round().astype(np.int32) for p in parse(d)]
    cv2.fillPoly(mask, pts, 255, lineType=cv2.LINE_AA, shift=4)
letters = cv2.resize(mask, (1920, 1080), interpolation=cv2.INTER_AREA) > 20
letters3 = cv2.dilate(letters.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))) > 0
gaps = [((a[1] + b[0]) / 2) for a, b in zip(wm['letters'][:-1], wm['letters'][1:])]
YL = int(round(sy(CY)))


def load(name):
    return np.asarray(Image.open(f'{FR}/{name}.png').convert('RGB')).astype(float)


def hexc(c):
    return '#%02x%02x%02x' % tuple(int(round(v)) for v in c)


def measure(name):
    im = load(name)
    R, G, B = im[..., 0], im[..., 1], im[..., 2]
    out = {}
    nl = ~letters3
    out['clippedRedPct'] = round(100 * float(((R >= 254) & nl).sum()) / R.size, 2)
    out['flatRedPct'] = round(100 * float(((R >= 250) & (G <= 40) & nl).sum()) / R.size, 2)
    # frame side edges at mid height: the gas and ember body (rows 25..45 px above and below the
    # line), and the streak line itself where it meets the edge (by design it crosses the frame)
    body_rows = np.r_[YL - 45:YL - 24, YL + 25:YL + 46]
    out['sideEdgesR'] = [round(float(R[body_rows, :4].mean()), 1), round(float(R[body_rows, -4:].mean()), 1)]
    out['sideEdgesStreakLine'] = [hexc(im[YL - 1:YL + 2, :4].reshape(-1, 3).max(0)), hexc(im[YL - 1:YL + 2, -4:].reshape(-1, 3).max(0))]
    # streak line in the gaps (max over the 3 rows around the line, +-2 px around each gap centre)
    line = []
    for g in gaps:
        x = int(round(sx(g)))
        patch = im[YL - 1:YL + 2, x - 2:x + 3].reshape(-1, 3)
        line.append(patch[patch.sum(1).argmax()])
    line = np.array(line)
    out['lineInGapsMax'] = hexc(line.max(0))
    out['lineInGapsMean'] = hexc(line.mean(0))
    # gaps between letters, 14 screen px above and below the line
    off = []
    for g in gaps:
        x = int(round(sx(g)))
        for dy in (-14, 14):
            off.append(im[YL + dy - 1:YL + dy + 2, x - 2:x + 3].reshape(-1, 3).mean(0))
    off = np.array(off)
    m = off.mean(0)
    out['gapsOffLineMean'] = hexc(m)
    out['gapsOffLine_GoverR'] = round(float(m[1] / max(m[0], 1)), 3)
    out['gapsOffLine_BoverR'] = round(float(m[2] / max(m[0], 1)), 3)
    # contrast of the white letters against the gaps (WCAG luminance ratio)
    def lum(c):
        c = np.asarray(c) / 255
        c = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
        return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
    out['letterVsGapContrast'] = round((1.05) / (lum(m) + 0.05), 2)
    # brown wisps: dim pixels whose green is above 0.3 of red
    dim = (R > 20) & (R < 120)
    brown = dim & (G > 0.3 * R)
    plate_box = np.zeros_like(R, bool)
    plate_box[int(sy(285)):int(sy(437)), int(sx(257)):int(sx(1011))] = True
    out['brownPct'] = round(100 * float(brown.sum()) / R.size, 3)
    out['brownPctOutsidePlateHalo'] = round(100 * float((brown & ~plate_box).sum()) / R.size, 3)
    # wisp contrast outside x 250..1030 (frame): red above a 25-px blurred surround
    hp = R - cv2.GaussianBlur(R, (0, 0), 25)
    outside = np.ones_like(R, bool)
    outside[:, int(sx(250)):int(sx(1030))] = False
    outside[YL - 30:YL + 31] = False          # the streak wings' line and glow are not wisps
    out['wispAboveSurroundOutside_p999'] = round(float(np.percentile(hp[outside], 99.9)), 1)
    out['wispAboveSurroundOutside_max'] = round(float(hp[outside].max()), 1)
    # gas body colour next to the name (median outside letters): upper lobe, lower lobe
    def band(y0, y1, x0=384, x1=895):
        sl = im[int(sy(y0)):int(sy(y1)), int(sx(x0)):int(sx(x1))].reshape(-1, 3)
        return hexc(np.median(sl, 0))
    out['upperLobeMedian'] = band(CY - 71, CY - 55)
    out['lowerLobeMedian'] = band(CY + 67, CY + 87)
    out['farGasMedian_x100'] = hexc(np.median(im[int(sy(CY - 80)):int(sy(CY + 90)), int(sx(90)):int(sx(110))].reshape(-1, 3), 0))
    # heat near the name: mean colour within 120 frame px of the word box, letters excluded
    near = np.zeros_like(R, bool)
    near[int(sy(wm['y'] - 120)):int(sy(wm['y'] + wm['h'] + 120)), int(sx(wm['x'] - 120)):int(sx(wm['x'] + wm['w'] + 120))] = True
    near &= nl
    out['nearNameMean'] = hexc(im[near].mean(0))
    out['nearNameCreamPct'] = round(100 * float(((G[near] > 180) & (R[near] > 240)).mean()), 2)
    band_rows = slice(YL - 160, YL + 160)
    out['bandMeanRGB'] = [round(float(v), 1) for v in im[band_rows].reshape(-1, 3).mean(0)]
    out['allMeanRGB'] = [round(float(v), 1) for v in im.reshape(-1, 3).mean(0)]
    # the heat's top edge: rise of red over 10 px, columns averaged over the central 500 px
    cols = slice(960 - 250, 960 + 250)
    prof = R[:, cols].mean(1)
    y0, y1 = int(sy(CY - 170)), int(sy(CY - 35))
    rise = prof[y0 + 10:y1 + 10] - prof[y0:y1]
    out['upperEdgeMaxRise10px'] = round(float(rise.max()), 1)
    out['upperEdgeMaxRiseAtY'] = int(y0 + int(rise.argmax()))
    side = np.concatenate([im[YL - 120:YL - 12, :40].reshape(-1, 3), im[YL + 12:YL + 120, :40].reshape(-1, 3),
                           im[YL - 120:YL - 12, -40:].reshape(-1, 3), im[YL + 12:YL + 120, -40:].reshape(-1, 3)])
    out['sideColourMedian'] = hexc(np.median(side, 0))
    out['cornerMax'] = int(max(im[:40, :40].max(), im[:40, -40:].max(), im[-40:, :40].max(), im[-40:, -40:].max()))
    return out


res = {}
for name in ('p0', 'p0.2', 'p0.4', 'p0.6', 'p0.8', 'p0.9', 'p1', 'fin-swell', 'fin-bloom'):
    try:
        res[name] = measure(name)
    except FileNotFoundError:
        pass
# breathing depth at p = 0.6 over the song's first 10 s (motion-p0.6 frames, 960x540)
import glob  # noqa: E402

envj = json.load(open(ENVELOPE))
files = sorted(glob.glob(f'{WORK}/tmp/motion-p06/f*.png'))
if files:
    s5 = max(960 / 1276, 540 / 720)
    oy5 = (540 - 720 * s5) / 2
    yl = int(round(oy5 + CY * s5))
    near5 = np.zeros((540, 960), bool)
    near5[int(oy5 + (wm['y'] - 60) * s5):int(oy5 + (wm['y'] + wm['h'] + 60) * s5), int((wm['x'] - 60) * s5):int((wm['x'] + wm['w'] + 60) * s5)] = True
    rows = []
    for i, fpath in enumerate(files):
        a5 = np.asarray(Image.open(fpath).convert('RGB')).astype(float)
        e = envj['values'][min(int(round(i / 30 * envj['fps'])), len(envj['values']) - 1)] / 255
        rows.append((e, a5[yl - 80:yl + 80, :, 0].mean(), a5[..., 0][near5].mean(), a5[..., 1][near5].mean()))
    rows = np.array(rows)
    pick = {'hit (env >= 0.85)': rows[:, 0] >= 0.85, 'between hits (env 0.35..0.6)': (rows[:, 0] >= 0.35) & (rows[:, 0] <= 0.6),
            'silent gap (env <= 0.25)': rows[:, 0] <= 0.25}
    res['breathing_p0.6'] = {k: {'frames': int(m.sum()), 'bandMeanR': round(float(rows[m, 1].mean()), 1) if m.any() else None,
                                 'nearNameMeanR': round(float(rows[m, 2].mean()), 1) if m.any() else None,
                                 'nearNameMeanG': round(float(rows[m, 3].mean()), 1) if m.any() else None} for k, m in pick.items()}
    h, bt = res['breathing_p0.6']['hit (env >= 0.85)'], res['breathing_p0.6']['between hits (env 0.35..0.6)']
    res['breathing_p0.6']['hitOverBetween_nearName_pct'] = round(100 * (h['nearNameMeanR'] / bt['nearNameMeanR'] - 1), 1)
    res['breathing_p0.6']['hitOverBetween_band_pct'] = round(100 * (h['bandMeanR'] / bt['bandMeanR'] - 1), 1)
    res['breathing_p0.6']['hitOverBetween_nearNameG_pct'] = round(100 * (h['nearNameMeanG'] / bt['nearNameMeanG'] - 1), 1)
json.dump(res, open(f'{WORK}/logs/12_measure.json', 'w'), indent=1)
shutil.rmtree(f'{WORK}/tmp/motion-p06', ignore_errors=True)   # measured; the clip motion-p0.6.mp4 keeps them
keys = ['clippedRedPct', 'flatRedPct', 'sideEdgesR', 'sideEdgesStreakLine', 'lineInGapsMax', 'gapsOffLineMean', 'gapsOffLine_GoverR',
        'gapsOffLine_BoverR', 'letterVsGapContrast', 'brownPct', 'brownPctOutsidePlateHalo', 'wispAboveSurroundOutside_p999',
        'upperLobeMedian', 'lowerLobeMedian', 'farGasMedian_x100', 'nearNameMean', 'nearNameCreamPct', 'bandMeanRGB',
        'upperEdgeMaxRise10px', 'upperEdgeMaxRiseAtY', 'sideColourMedian', 'cornerMax']
frames_res = {k: v for k, v in res.items() if k.startswith(('p', 'fin'))}
print('metric'.ljust(32) + ''.join(n.rjust(16) for n in frames_res))
for k in keys:
    print(k.ljust(32) + ''.join(str(frames_res[n][k]).rjust(16) for n in frames_res))
print(json.dumps(res.get('breathing_p0.6'), indent=1))
