"""B. Find the stretch where the title card stands still; per-frame statistics.

Writes logs/02_stand.tsv (frame, time, mean |diff| to the reference inside the
glow box, max, 99.9th percentile, core brightness) and frames/stand.npz with the
float frames (Chrome tone) of the candidate range for 03_plate.py.
"""
import numpy as np

from common import WORK, FPS, decode_ffmpeg, chrome_tone

FIRST, COUNT = 630, 116           # 21.0 s .. 24.83 s
GX0, GX1, GY0, GY1 = 310, 960, 295, 430   # glow box with margin (lead: x 330-937, y 315-407)

frames = decode_ffmpeg(FIRST, COUNT)
tone = chrome_tone(frames).astype(np.float32)          # what Chrome shows
box = tone[:, GY0:GY1, GX0:GX1, :]

# Reference: median of a surely-standing window (22.0 .. 23.0 s), then refine.
ref_idx = [i for i in range(COUNT) if 22.0 <= (FIRST + i) / FPS < 22.9]
ref = np.median(box[ref_idx], axis=0)
rows = []
for i in range(COUNT):
    d = np.abs(box[i] - ref)
    core = box[i][(ref > 128).any(-1)].mean() if (ref > 128).any() else 0
    rows.append((FIRST + i, (FIRST + i) / FPS, float(d.mean()), float(d.max()),
                 float(np.percentile(d, 99.9)), float(core), float(box[i].mean())))
with open(f'{WORK}/logs/02_stand.tsv', 'w') as f:
    f.write('frame\ttime\tmeanAbs\tmax\tp99.9\tcoreMean\tboxMean\n')
    for r in rows:
        f.write('%d\t%.3f\t%.3f\t%.1f\t%.1f\t%.2f\t%.3f\n' % r)
np.savez_compressed(f'{WORK}/frames/stand.npz', first=FIRST, tone=tone.astype(np.float16),
                    coded=frames)
for r in rows:
    print('%d\t%.3f\t%.3f\t%.1f\t%.1f\t%.2f\t%.3f' % r)
