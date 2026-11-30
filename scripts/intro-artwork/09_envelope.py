"""E. The song's loudness curve for the light's breathing: src/intro/data/envelope.json.

Low band (kick and bass): 4th-order Butterworth low-pass at 150 Hz on the mono
mix; amplitude envelope with a fast attack (8 ms) and a slower release (160 ms);
sampled at 30 fps (the peak within each frame, so no beat falls between two
samples). Round 2: normalised between a ROLLING 5th and 95th percentile (+-6 s,
smoothed over 1 s, gain capped at 2.5x the global range) so the quiet intro,
where a loading page lives, breathes as strongly as the rest; 0.75 local +
0.25 global keeps the drop at 32 s reading stronger. A release floor (the
value may fall by at most a factor exp(-1/30 / 0.11) per frame, i.e. it sinks
over about 300 ms) stops the light snapping to 0 in the song's silent gaps.
Tempo: autocorrelation of the envelope's rises (onset strength); clear beats:
peaks of the envelope with prominence >= 60 (of 255) at least 0.25 s apart.
Writes src/intro/data/envelope.json, preview/envelope.png, logs/09_envelope.json.
(The song's fuller data for the letters' lights, src/intro/data/song.json, is made by
scripts/make-intro-song-data.mjs; envelope.json stays the fallback.)
"""
import json
import os
import subprocess

import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
from scipy.signal import butter, find_peaks, sosfiltfilt, sosfilt  # noqa: E402

from common import DATA, ENVELOPE, FFMPEG, SONG, WORK, need, prettier_write  # noqa: E402

SR, FPS = 44100, 30
ATTACK, RELEASE = 0.008, 0.160

raw = subprocess.run([FFMPEG, '-v', 'error', '-i', need(SONG, 'song'), '-map', '0:a:0', '-ac', '1', '-ar', str(SR),
                      '-f', 'f32le', '-'], check=True, capture_output=True).stdout
x = np.frombuffer(raw, np.float32).astype(np.float64)
dur = len(x) / SR
low = sosfiltfilt(butter(4, 150, 'low', fs=SR, output='sos'), x)

# envelope follower on |low|: one-pole smoothing with separate attack and release
a_att = np.exp(-1 / (ATTACK * SR))
a_rel = np.exp(-1 / (RELEASE * SR))
rect = np.abs(low)
env = np.empty_like(rect)
e = 0.0
for i in range(len(rect)):          # plain loop: about 10 s for the whole song
    v = rect[i]
    e = a_att * e + (1 - a_att) * v if v > e else a_rel * e + (1 - a_rel) * v
    env[i] = e

n = int(np.ceil(dur * FPS))
frames = np.array([env[int(i * SR / FPS):int((i + 1) * SR / FPS)].max() if int(i * SR / FPS) < len(env) else 0
                   for i in range(n)])
lo, hi = np.percentile(frames, 5), np.percentile(frames, 98)
glob = np.clip((frames - lo) / (hi - lo), 0, 1)
HALF = int(6 * FPS)
lo_l = np.array([np.percentile(frames[max(0, i - HALF):i + HALF + 1], 5) for i in range(n)])
hi_l = np.array([np.percentile(frames[max(0, i - HALF):i + HALF + 1], 95) for i in range(n)])   # 95: the intro's hits are sparse
k1 = np.ones(FPS) / FPS                                        # smooth the bounds over 1 s
pad = lambda a: np.pad(a, (FPS, FPS), mode='edge')            # noqa: E731
lo_l = np.convolve(pad(lo_l), k1, 'same')[FPS:-FPS]
hi_l = np.convolve(pad(hi_l), k1, 'same')[FPS:-FPS]
rng_l = np.maximum(hi_l - lo_l, (hi - lo) / 2.5)               # gain at most 2.5x the global one
local = np.clip((frames - lo_l) / rng_l, 0, 1)
mixed = np.clip(0.75 * local + 0.25 * glob, 0, 1)
TAU = 0.11                                                     # release floor: sinks over ~300 ms
fall = np.exp(-1 / (FPS * TAU))
norm = mixed.copy()
for i in range(1, n):
    norm[i] = max(mixed[i], norm[i - 1] * fall)
values = np.rint(norm * 255).astype(int)

# tempo from the onset strength (positive differences) by autocorrelation, 60..200 BPM
onset = np.clip(np.diff(norm, prepend=norm[0]), 0, None)
onset = onset - onset.mean()
ac = np.correlate(onset, onset, 'full')[len(onset) - 1:]
lags = np.arange(len(ac))
bpm_of = lambda lag: 60 * FPS / lag  # noqa: E731
ok = (bpm_of(np.maximum(lags, 1)) >= 60) & (bpm_of(np.maximum(lags, 1)) <= 200) & (lags > 0)
best = lags[ok][np.argmax(ac[ok])]
# refine with parabolic interpolation
y0, y1, y2 = ac[best - 1], ac[best], ac[best + 1]
frac = 0.5 * (y0 - y2) / (y0 - 2 * y1 + y2) if (y0 - 2 * y1 + y2) != 0 else 0
tempo = bpm_of(best + frac)
peaks, props = find_peaks(values, prominence=60, distance=int(0.25 * FPS))
peaks_per_min = len(peaks) / (dur / 60)
# the steady middle (exclude intro/outro quarters) for the beat count
mid = (peaks / FPS > dur * 0.15) & (peaks / FPS < dur * 0.9)
mid_rate = mid.sum() / ((dur * 0.75) / 60)
# where the kick runs on every beat: first and last clear beat of the long dense stretch
gaps = np.diff(peaks) / FPS
dense = peaks[1:][gaps < 0.8] / FPS
drop_from, drop_to = (float(dense.min()), float(dense.max())) if len(dense) else (0.0, 0.0)
drop_rate = ((peaks / FPS >= drop_from) & (peaks / FPS <= drop_to)).sum() / ((drop_to - drop_from) / 60) if drop_to > drop_from else 0

os.makedirs(DATA, exist_ok=True)
with open(ENVELOPE, 'w') as f:
    json.dump({'fps': FPS, 'values': values.tolist()}, f, separators=(',', ':'))
    f.write('\n')

print(prettier_write(ENVELOPE))

# --- plot: two panels on one time axis (no dual axis), plus a 10 s close-up
win = int(SR / FPS)
level_db = np.array([20 * np.log10(np.sqrt(np.mean(x[i * win:(i + 1) * win] ** 2)) + 1e-9) for i in range(n)])
t = np.arange(n) / FPS
plt.rcParams.update({'font.family': 'Helvetica', 'font.size': 10, 'axes.edgecolor': '#9aa0a6',
                     'axes.labelcolor': '#3c4043', 'xtick.color': '#5f6368', 'ytick.color': '#5f6368'})
fig, ax = plt.subplots(4, 1, figsize=(14, 11), dpi=110, gridspec_kw={'height_ratios': [1, 1, 1.2, 1.2]})
ax[0].plot(t, level_db, color='#80868b', lw=0.8)
ax[0].set_ylabel('level, dBFS (RMS)')
ax[0].set_ylim(-60, 2)
ax[0].set_title('Song level (whole mix, RMS per 1/30 s)', loc='left', fontsize=11, color='#202124')
ax[1].plot(t, values, color='#c5221f', lw=0.9)
ax[1].plot(peaks / FPS, values[peaks], 'o', ms=3, color='#202124')
ax[1].set_ylabel('envelope 0..255')
ax[1].set_title(f'envelope.json: low band < 150 Hz, rolling 5..95 % normalisation (+-6 s), release floor ~300 ms, 30 fps; '
                f'{len(peaks)} clear beats (dots), tempo {tempo:.1f} BPM', loc='left', fontsize=11, color='#202124')
for idx, (z0, z1, what) in ((2, (0.0, 20.0, 'First 20 s (where a loading page lives)')), (3, (30.0, 40.0, 'Close-up 30..40 s, the drop'))):
    m = (t >= z0) & (t < z1)
    ax[idx].plot(t[m], (level_db[m] - level_db.max()) / 40 * 255 + 255, color='#80868b', lw=0.8)
    ax[idx].plot(t[m], glob[m] * 255, color='#e8a29e', lw=0.8, ls='--')
    ax[idx].plot(t[m], values[m], color='#c5221f', lw=1.2)
    pm = (peaks / FPS >= z0) & (peaks / FPS < z1)
    ax[idx].plot(peaks[pm] / FPS, values[peaks[pm]], 'o', ms=4, color='#202124')
    ax[idx].axhline(220, color='#9aa0a6', lw=0.6, ls=':')
    ax[idx].set_title(f'{what}: grey = level (last 40 dB), dashed = round-1 global normalisation, red = envelope.json, dotted = 220',
                      loc='left', fontsize=11, color='#202124')
    ax[idx].set_ylabel('0..255')
    ax[idx].set_ylim(-5, 265)
for a in ax:
    a.grid(axis='y', color='#e8eaed', lw=0.6)
    a.spines[['top', 'right']].set_visible(False)
ax[3].set_xlabel('song time, s')
fig.tight_layout()
fig.savefig(f'{WORK}/preview/envelope.png')

log = {'durationSec': round(dur, 3), 'frames': int(n), 'p5': float(lo), 'p98': float(hi),
       'tempoBpm': round(float(tempo), 2), 'clearBeats': int(len(peaks)), 'clearBeatsPerMinute': round(float(peaks_per_min), 1),
       'clearBeatsPerMinuteMiddle': round(float(mid_rate), 1), 'meanValue': round(float(values.mean()), 1),
       'denseFromSec': round(drop_from, 2), 'denseToSec': round(drop_to, 2), 'clearBeatsPerMinuteDense': round(float(drop_rate), 1),
       'bytes': len(open(ENVELOPE, 'rb').read()),
       'hitsFirst15s': [int(values[p_]) for p_ in peaks[peaks / FPS < 15]],
       'hitsFirst15sRound1Global': [int(round(glob[p_] * 255)) for p_ in peaks[peaks / FPS < 15]],
       'meanPeak15to32s': round(float(values[peaks[(peaks / FPS >= 15) & (peaks / FPS < 32)]].mean()), 1),
       'meanPeakFrom32s': round(float(values[peaks[peaks / FPS >= 32]].mean()), 1),
       'meanFloorFrom32s': round(float(np.percentile(values[int(32 * FPS):int(77 * FPS)], 10)), 1),
       'meanFloorFirst15s': round(float(np.percentile(values[:int(15 * FPS)], 10)), 1)}
json.dump(log, open(f'{WORK}/logs/09_envelope.json', 'w'), indent=1)
print(json.dumps(log, indent=1))
