"""B. The standing title card: plate.png, the standing stretch and takeoverAt.

Input: frames/stand.npz from 02_stand.py (Chrome tone of frames 630..745).
- Standing frames: consecutive change inside the glow box below STILL_DIFF
  (mean |diff| to the previous frame) and not fading (box energy within 1.5 %
  of the run's median). The last run before the fade is the standing stretch.
- The card is not perfectly still: the lettering pushes in very slowly with an
  ease-out (core width 505.9 px at 22.4 s, 509.95 px at 23.8 s, 510.2 px at
  24.0 s) and the glow breathes a little, so neighbouring frames differ by up to
  about 10 levels at letter edges. The plate is therefore the mean of the frames
  centred on the takeover (takeover-4 .. takeover+5, centre takeover+0.5: a switch
  can only land on the takeover frame or one after it); values that are noise
  (blurred mean below NOISE) are set to 0.
- takeoverAt: the latest frame start that leaves MARGIN_FRAMES standing frames
  after it, provided every frame from it to the end of the stretch matches the
  plate within noise.
Writes public/intro/plate.png, frames/plate_f32.npy (float plate for the
previews), logs/03_plate.json.
"""
import json
import os

import cv2
import numpy as np
from PIL import Image

from common import FPS, FH, FW, INTRO, WORK, save_json

STILL_DIFF = 0.4
MARGIN_FRAMES = 11       # about 0.37 s between the takeover and the first fading frame
NOISE = 0.5              # 8-bit levels: below this the mean rounds to 0 anyway
BOX = (230, 1050, 270, 450)  # x0, x1, y0, y1: all of the glow (mean > 0.25 spans x 247-1026, y 282-438)

z = np.load(f'{WORK}/frames/stand.npz')
first = int(z['first'])
tone = z['tone'].astype(np.float32)[..., 1]   # the card is grey: R = G = B exactly
x0, x1, y0, y1 = BOX
box = tone[:, y0:y1, x0:x1]
dprev = np.r_[np.inf, np.abs(np.diff(box, axis=0)).mean(axis=(1, 2))]
energy = box.sum(axis=(1, 2))

# Runs of still frames.
runs, start = [], None
for i, d in enumerate(dprev):
    if d < STILL_DIFF and start is None:
        start = i
    if (d >= STILL_DIFF or i == len(dprev) - 1) and start is not None:
        end = i - 1 if d >= STILL_DIFF else i
        # the run starts one frame earlier: the first still frame is the one before
        runs.append((start - 1, end))
        start = None
# Drop fading / dark frames at the tail of each run.
clean = []
for a, b in runs:
    med = np.median(energy[a:b + 1])
    idx = [i for i in range(a, b + 1) if abs(energy[i] - med) < 0.015 * med and energy[i] > 1e5]
    if idx:
        clean.append((idx[0], idx[-1]))
clean = [r for r in clean if r[1] - r[0] + 1 >= 15]
stand_a, stand_b = clean[-1]
F = lambda i: first + i  # noqa: E731

# Plate from the frames around the takeover: from PLATE_FROM to the end.
take_i = stand_b - MARGIN_FRAMES + 1
plate_from, plate_to = max(stand_a, take_i - 4), min(stand_b, take_i + 5)
plate = tone[plate_from:plate_to + 1].mean(axis=0)

# Noise floor: anything whose neighbourhood averages below NOISE is background.
blur = cv2.GaussianBlur(plate, (0, 0), 2.0)
plate_clean = np.where(blur < NOISE, 0.0, plate)
plate_u8 = np.clip(np.rint(plate_clean), 0, 255).astype(np.uint8)
removed = plate[(blur < NOISE)]
np.save(f'{WORK}/frames/plate_f32.npy', plate_clean.astype(np.float32))

rgb = np.repeat(plate_u8[..., None], 3, axis=2)
os.makedirs(INTRO, exist_ok=True)
Image.fromarray(rgb, 'RGB').save(f'{INTRO}/plate.png', optimize=True)

# Differences of the displayed frames (Chrome tone, 8-bit as shown) to the plate.
rows = []
for i in range(stand_a, min(stand_b + 4, len(tone))):
    shown = np.rint(tone[i])
    d = np.abs(shown - plate_u8.astype(np.float32))
    rows.append({'frame': F(i), 'time': round(F(i) / FPS, 4), 'meanAbs': round(float(d.mean()), 4),
                 'meanAbsGlow': round(float(d[y0:y1, x0:x1].mean()), 4),
                 'max': int(d.max()), 'p99_9': round(float(np.percentile(d[y0:y1, x0:x1], 99.9)), 1),
                 'pixelsOver4': int((d > 4).sum())})
# Frame-to-frame noise inside the stretch, for reference.
pair = np.abs(np.diff(np.rint(tone[stand_a:stand_b + 1]), axis=0))
noise = {'consecutiveMax': [int(x) for x in pair.reshape(len(pair), -1).max(1)],
         'consecutiveMeanGlow': round(float(pair[:, y0:y1, x0:x1].mean()), 4)}

ys, xs = np.nonzero(plate_u8 > 0)
out = {
    'runs': [[F(a), F(b), round(F(a) / FPS, 3), round(F(b) / FPS, 3)] for a, b in clean],
    'standing': {'firstFrame': F(stand_a), 'lastFrame': F(stand_b),
                 'from': round(F(stand_a) / FPS, 4), 'to': round((F(stand_b) + 1) / FPS, 4)},
    'fadeStartsFrame': F(stand_b) + 1,
    'plateFrames': [F(plate_from), F(plate_to)],
    'takeoverFrame': F(take_i), 'takeoverAt': round(F(take_i) / FPS, 4),
    'noiseRemoved': {'pixels': int((removed > 0).sum()), 'maxValue': round(float(removed.max()), 3)},
    'plateNonzeroBox': [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())],
    'plateMax': int(plate_u8.max()),
    'diffToPlate': rows, 'noise': noise,
    'dprev': [[F(i), round(float(dprev[i]), 3)] for i in range(len(dprev))],
}
save_json(f'{WORK}/logs/03_plate.json', out)
print(json.dumps({k: v for k, v in out.items() if k not in ('dprev', 'diffToPlate')}, indent=1))
for r in rows:
    print(r)
