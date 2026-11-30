"""D. The loading page's light (rounds 2 to 4): ember, gas-a, heat, gas-b, streak-core, streak-l,
streak-r, bloom, flare (WebP) and grain (PNG).

All light textures are display-referred sRGB values ADDED to the picture (mix-blend-mode:
plus-lighter), designed so that opacity 1 is the intended peak. Each one falls to exactly 0
before its border (checked again after WebP compression), carries a fine triangular dither
(+-1 LSB) baked in before quantisation, and the three gas tiles repeat seamlessly in x (noise
synthesised on a periodic grid). gas-a and heat are the SAME gas field (same seed, same tile,
same box): gas-a carries it in reds, heat carries its densest filaments in gold, cream and
white, and the page drifts both in lock-step while heat is masked tightly around the name.
That is how "hottest next to the name" stays static while the gas flows through it.

Round-2 changes (design critic): continuous domain-warped fractal gas instead of thresholded
veins; asymmetric disc (upper lobe narrow and hot, lower lobe broad and deep red, a wavering
lane); gas-a and gas-b in reds only (no gold that turns brown at low opacity); gold, cream
and white only in heat; bigger tiles (4096 px for a 1680-px box); the streak split into two
wings that grow outwards from the ends of the name plus a dim red through-line; a blue-poor
bloom; the finale's flare (the point of light at 20.50 s).

Round-3 changes (design critic, round 2): the ember is stored lossless (lossy WebP had smoothed
its baked dither into 8x8 blocks in the dim tails); the upper lobe of the gas disc is
asymmetric (soft above, sigma 54 instead of 26) and its crest wavers by about 12 px along x,
the heat's onset is feathered (a toe from t 0.06 instead of a straight start at 0.18), and the
fine filaments bend along arcs of their own (7 px more at the skin; bending the whole field
instead moved the hottest clouds out of the upper lobe), so the hot upper lobe no longer has a
straight, crisp top edge like a cloud bank; the flare's lens is cream-gold instead of gold over
peach.

Round-4 change (design critic, round 3): the flare's dim light is red. Its lens and round halo are
coloured by their own value (red when dim, orange in the middle, cream-gold only where bright)
and its tail is pure red, so the finale no longer lays a brown haze over the black frame from
about 730 to 930 ms. The white core is unchanged. No other texture changed.

Writes public/intro/*.webp, grain.png, frames/texture_boxes.json, logs/07_textures.json,
tmp/textures-sheet.png.
"""
import json
import os

import cv2
import numpy as np
from PIL import Image
from scipy.ndimage import map_coordinates

from common import BRAND, INTRO, WORK, save_json, srgb_decode, srgb_encode
from svgpath import parse, svg_paths

RNG = np.random.default_rng(20261126)
geom = json.load(open(f'{WORK}/frames/wordmark_geom.json'))
CX = geom['x'] + geom['w'] / 2          # centre of the lettering in frame px (639.55)
CY = geom['y'] + geom['h'] / 2          # (361.02); cap line CY - 25, baseline CY + 25

# The video's fire (quasar at 19.6 s, black-hole ring at 13.2 s), pushed a little towards a true
# red for the owner's "red glow". sRGB.
PAL = {
    'deepRed': (0x5c, 0x06, 0x03),
    'red': (0xb3, 0x14, 0x08),       # video #8f2611, redder and brighter
    'ember': (0xd9, 0x3d, 0x12),     # video #bd6322, pushed to red
    'gold': (0xe8, 0x8a, 0x34),      # video #d59a46, warmer
    'cream': (0xf4, 0xcc, 0x8a),     # video #e9cb81
    'whiteHot': (0xff, 0xf2, 0xe2),  # video white core #f0ede3, a touch hotter
    'hotRed': (0xe0, 0x26, 0x0e),    # the veil-in rim's red; the flare's dim light (round 4)
    'orange': (0xff, 0x7a, 0x2e),    # the veil-in rim's orange; the flare between red and cream
}
P = {k: np.array(v, float) / 255 for k, v in PAL.items()}
LIN = {k: srgb_decode(v) for k, v in P.items()}


def ramp(t, stops):
    """Colour ramp interpolated in linear light. stops = [(t, linear rgb), ...] -> linear rgb."""
    t = np.clip(t, stops[0][0], stops[-1][0]).astype(np.float32)
    out = np.zeros(t.shape + (3,), np.float32)
    for (a0, c0), (a1, c1) in zip(stops[:-1], stops[1:]):
        m = (t >= a0) & (t <= a1)
        u = ((t - a0) / max(a1 - a0, 1e-9))[..., None]
        val = np.asarray(c0, np.float32) + (np.asarray(c1, np.float32) - np.asarray(c0, np.float32)) * u
        out = np.where(m[..., None], val, out)
    return out


def noise(h, w, beta, stretch=1.0, seed=0, kmin=1.5, kmax=None):
    """Fractal noise from the Fourier domain: periodic in x and y, zero mean, unit std.
    Features are `stretch` times longer along x than along y. kmin/kmax in cycles per tile
    height (low cut) and a soft high cut, so nothing aliases."""
    rng = np.random.default_rng(seed)
    ky = np.fft.fftfreq(h)[:, None] * h            # cycles per height
    kx = np.fft.rfftfreq(w)[None, :] * h           # cycles per (height-sized) length along x
    k = np.sqrt((kx * stretch) ** 2 + ky ** 2)
    amp = 1.0 / np.maximum(k, kmin) ** beta
    if kmax:
        amp *= np.exp(-(k / kmax) ** 2)
    amp[0, 0] = 0
    spec = amp * np.exp(1j * rng.uniform(0, 2 * np.pi, amp.shape))
    n = np.fft.irfft2(spec, s=(h, w)).astype(np.float32)
    return (n - n.mean()) / n.std()


def periodic_1d(n, seed, terms):
    """A smooth periodic curve over n samples in about -1..1: sum of a few sines."""
    rs = np.random.default_rng(seed)
    xx = (np.arange(n) + 0.5) / n * 2 * np.pi
    c = sum(a * np.sin(k * xx + rs.uniform(0, 2 * np.pi)) for k, a in terms)
    return (c / np.abs(c).max()).astype(np.float32)


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def finish(lin, margin=0):
    """linear rgb -> sRGB, hard zero margin, triangular dither (+-1 LSB, only where lit), uint8."""
    rgb = srgb_encode(np.clip(lin, 0, 1)).astype(np.float32)
    h, w = rgb.shape[:2]
    if margin:
        rgb[:margin] = 0
        rgb[h - margin:] = 0
        rgb[:, :margin] = 0
        rgb[:, w - margin:] = 0
    dither = (RNG.random(rgb.shape, dtype=np.float32) - RNG.random(rgb.shape, dtype=np.float32))
    q = np.rint(np.clip(rgb * 255 + dither * (rgb > 0.5 / 255), 0, 255)).astype(np.uint8)
    return q


def save_webp(q, name, quality=90, lossless=False):
    """Lossy WebP (q 90) for the light textures; lossless for the thin streaks, whose bright
    1-px line makes lossy blocks ring 1..4 levels onto the borders (they must be exactly 0),
    and for the ember, whose dim, smooth tails need their baked dither intact."""
    path = f'{INTRO}/{name}.webp'
    if lossless:
        Image.fromarray(q, 'RGB').save(path, 'WEBP', lossless=True, quality=100, method=6)
    else:
        Image.fromarray(q, 'RGB').save(path, 'WEBP', quality=quality, method=6, use_sharp_yuv=True)
    back = np.asarray(Image.open(path).convert('RGB')).astype(int)
    err = np.abs(back - q.astype(int))
    border = np.concatenate([back[0].ravel(), back[-1].ravel(), back[:, 0].ravel(), back[:, -1].ravel()])
    return {'file': f'{name}.webp', 'size': [q.shape[1], q.shape[0]], 'bytes': os.path.getsize(path),
            'borderMax': int(border.max()), 'topBottomRowsMax': int(max(back[:3].max(), back[-3:].max())),
            'leftRightColsMax': int(max(back[:, :3].max(), back[:, -3:].max())),
            'webpMeanAbsErr': round(float(err.mean()), 3), 'webpMaxErr': int(err.max()),
            'peak': [int(v) for v in back.reshape(-1, 3).max(0)]}


def wordmark_mask(box, tw, th, ss=4):
    """Rasterise the traced lettering into a tw x th texture covering `box` (frame px)."""
    svg = open(f'{BRAND}/wordmark.svg').read()
    bx, by, bw, bh = box
    sx, sy = tw * ss / bw, th * ss / bh
    m = np.zeros((th * ss, tw * ss), np.uint8)
    for d in svg_paths(svg):
        pts = [(((p + [geom['x'], geom['y']]) - [bx, by]) * [sx, sy] * 16).round().astype(np.int32) for p in parse(d)]
        cv2.fillPoly(m, pts, 255, lineType=cv2.LINE_AA, shift=4)
    return cv2.resize(m.astype(np.float32) / 255, (tw, th), interpolation=cv2.INTER_AREA)


def mirror_corr(q):
    """Correlation of the texture's row profile (mean red per row) with its own mirror image
    about the box centre: 1 = symmetric bars, the critic's limit is 0.9."""
    prof = q[..., 0].astype(float).mean(1)
    a, b = prof - prof.mean(), prof[::-1] - prof.mean()
    return round(float((a * b).sum() / np.sqrt((a * a).sum() * (b * b).sum())), 3)


boxes, log = {}, {}

# ------------------------------------------------------------------ ember
# A very wide, low, deep-red haze, an ellipse of 3:1, soft, a little turbulence. Static (no
# drift). Round 2: concentrated on the name, so it warms the black around the word and falls to
# about a quarter of its centre value (in sRGB) at the frame's side edges instead of filling them.
TW, TH = 1024, 352
bw, bh = 2240.0, 770.0                          # frame px; 2.19 frame px per texel
box = [CX - bw / 2, CY - bh / 2, bw, bh]
y, x = np.mgrid[0:TH, 0:TW].astype(np.float32)
dx = ((x + 0.5) / TW - 0.5) * bw                # frame px from the name's centre
dy = ((y + 0.5) / TH - 0.5) * bh
turb = noise(TH, TW, 2.2, stretch=2.5, seed=11)
r = np.sqrt(dx ** 2 + (3.0 * dy) ** 2) * (1 + 0.07 * turb)
plummer = (1 + (r / 430.0) ** 2) ** -1.6            # soft core, long tail
win = np.clip(1 - (np.sqrt(dx ** 2 + (3.0 * dy) ** 2) / 1090.0) ** 2, 0, 1) ** 2   # exactly 0 at r = 1090
inten = plummer * win * (0.92 + 0.08 * np.tanh(turb))
lin = ramp(inten, [(0.0, (0, 0, 0)), (0.18, LIN['deepRed'] * 0.55), (0.55, LIN['deepRed'] * 1.6), (1.0, LIN['red'] * 0.62)])
q = finish(lin, 4)
log['ember'] = save_webp(q, 'ember', lossless=True)     # lossless: keeps the baked dither in the dim tails
boxes['ember'] = {'box': box}

# ------------------------------------------------------------------ gas field (gas-a + heat)
GW, GH = 4096, 1152
gbw, gbh = 1680.0, 472.5                 # one tile in frame px (2.44 texels per frame px)
K = GW / gbw


def gas_field(seed, TW, TH, bw, bh, stretch_mid, stretch_out, arc_px, curl_px, lognorm, profile,
              fine_stretch=28.0, fine_amt=0.5, amp_var=None, fine_arc_px=0.0):
    """A turbulent, horizontally stretched gas field, periodic in x, as intensity (about 0..1+).

    The noise lives in a 'stream' space (u, w): u = x (periodic), w = g(dy), where g squeezes the
    rows near the mid-plane so the same noise is stretch_mid : 1 there and stretch_out : 1 at the
    outer skin. Streamlines bend into gentle arcs (a low-frequency periodic shift of w along x,
    stronger outside), and a mid-frequency domain warp curls them. Two scales: the body (clouds
    of gas, log-normal of warped fractal noise) and fine streaks drawn along the same streamlines
    (fine_stretch : 1, like the brushed filaments of the quasar at 19.6 s). No thresholds.
    fine_arc_px (round 3) bends the fine filaments by a further set of arcs of their own, so they
    curve like the quasar's streamlines while the big clouds (and so where the hottest gas sits)
    stay where they were."""
    k = TW / bw
    xs = (np.arange(TW, dtype=np.float32) + 0.5)                       # texels
    dys = ((np.arange(TH, dtype=np.float32) + 0.5) / TH - 0.5) * bh     # frame px from the centre
    s = 60.0
    gain = stretch_mid / stretch_out - 1
    g = dys + gain * s * np.tanh(dys / s)                               # stream coordinate, frame px
    span = 2 * (np.abs(g).max() + arc_px * 3 + curl_px * 4 + 40)
    HN = int(np.ceil(span * k / 64) * 64)                               # noise rows in texels
    base = noise(HN, TW, 1.6, stretch=stretch_out, seed=seed, kmin=2.0, kmax=HN / 2.5)
    fine = noise(HN, TW, 1.1, stretch=fine_stretch, seed=seed + 5, kmin=10.0, kmax=HN / 1.2)
    curl_u = noise(HN, TW, 2.4, stretch=stretch_out, seed=seed + 1, kmin=2.5)
    curl_w = noise(HN, TW, 2.4, stretch=stretch_out, seed=seed + 2, kmin=2.5)
    dens = noise(HN, TW, 2.3, stretch=stretch_out * 1.5, seed=seed + 3, kmin=1.5)
    arc = periodic_1d(TW, seed + 4, ((1, 0.6), (2, 1.0), (3, 0.5), (5, 0.25)))   # gentle arcs along x
    X, DY = np.meshgrid(xs, dys)
    G = np.broadcast_to(g[:, None], X.shape)
    W = G + arc[None, :] * (arc_px * (0.35 + np.abs(DY) / 120.0))         # outer streamlines bend more
    rows = W * k + HN / 2
    cu = map_coordinates(curl_u, [rows, X], order=1, mode='grid-wrap')
    cw = map_coordinates(curl_w, [rows, X], order=1, mode='grid-wrap')
    U2 = X + cu * curl_px * k * stretch_out
    R2 = rows + cw * curl_px * k
    n = map_coordinates(base, [R2, U2], order=3, mode='grid-wrap')
    if fine_arc_px:
        arc_f = periodic_1d(TW, seed + 6, ((2, 0.7), (3, 1.0), (5, 0.6), (8, 0.35)))
        R2f = R2 + arc_f[None, :] * (fine_arc_px * (0.35 + np.abs(DY) / 120.0)) * k
    else:
        R2f = R2
    nf = map_coordinates(fine, [R2f, U2], order=3, mode='grid-wrap')
    d = map_coordinates(dens, [rows, X], order=1, mode='grid-wrap')
    body = np.exp(lognorm * n - 0.5 * lognorm ** 2)                      # mean 1, soft clouds
    streaks = 1 + fine_amt * np.tanh(0.9 * nf)                           # brushed filaments
    inten = (0.40 + 0.60 * body * (0.75 + 0.25 * np.tanh(1.2 * d))) * streaks
    prof = profile(DY, X / TW)
    return (inten * prof).astype(np.float32), prof


def profile_a(DY, U):
    """gas-a: an edge-on disc, not mirror-symmetric. Upper lobe narrow and hot (38 px above the
    cap line), lower lobe broad and deep (52 px below the baseline), a dust lane between them in
    which the name sits; the lane's centre wavers by about 8 px along x. Round 3: the upper lobe
    is soft on its outer side (sigma 54 above its crest, 26 below it, towards the name) and its
    crest wavers on its own by about 12 px along x, so its top is no straight horizon. The upper
    lobe is a little stronger (0.92 instead of 0.80) and the lower one dimmer (0.60 instead of
    0.74), so the smeared crest does not make the two lobes alike (mirror correlation 0.66)."""
    lc = 4.0 + 8.0 * periodic_1d(DY.shape[1], 404, ((1, 1.0), (2, 0.7), (3, 0.4), (4, 0.25)))[None, :]
    n = DY.shape[1]
    up_amp = 0.92 + 0.20 * periodic_1d(n, 405, ((1, 0.5), (2, 1.0), (3, 0.8), (5, 0.4)))[None, :]   # not one even bar
    lo_amp = 0.60 * (0.75 + 0.25 * periodic_1d(n, 406, ((1, 0.8), (2, 0.6), (4, 0.6), (6, 0.3)))[None, :])
    crest = lc - 67.0 + 12.0 * periodic_1d(n, 407, ((2, 1.0), (3, 0.8), (5, 0.6), (7, 0.45), (11, 0.3)))[None, :]
    sig_up = np.where(DY < crest, 54.0, 26.0)
    up = up_amp * np.exp(-0.5 * ((DY - crest) / sig_up) ** 2)
    lo = lo_amp * np.exp(-0.5 * ((DY - (lc + 73.0)) / 44.0) ** 2)
    skin = 0.20 * np.exp(-0.5 * ((DY - 20.0) / 150.0) ** 2)
    lane = 1 - 0.80 * np.exp(-0.5 * ((DY - lc) / 24.0) ** 2)
    win = np.clip(1 - (DY / 225.0) ** 2, 0, 1) ** 2
    return (up + lo + skin) * lane * win


field, prof_a = gas_field(101, GW, GH, gbw, gbh, stretch_mid=8.0, stretch_out=3.0, arc_px=9.0, curl_px=7.0,
                          lognorm=0.85, profile=profile_a, fine_arc_px=7.0)
lobe_mask = prof_a > 0.35 * prof_a.max()
t = field / np.percentile(field[lobe_mask], 99.7)            # 1 = the densest 0.3 % of the lobes

# gas-a: reds only (G stays below 0.3 R at every level, so no wisp turns brown when faint)
lin = ramp(np.clip(t, 0, 1.2), [(0.0, (0, 0, 0)), (0.10, LIN['deepRed'] * 0.35), (0.32, LIN['deepRed']),
                                (0.62, LIN['red']), (0.95, (LIN['red'] + LIN['ember']) / 2), (1.2, LIN['ember'])])
q = finish(lin)
q[:3] = 0
q[-3:] = 0
log['gas-a'] = save_webp(q, 'gas-a', quality=90)
log['gas-a']['mirrorCorr'] = mirror_corr(q)
gasA_q = q

# heat: the same field, only its densest gas, in gold, cream and white (top 2 % cream, top
# 0.3 % white-hot). Masked tightly round the name in the page. Round 3: the onset is feathered
# (black until 0.06, a slow ember toe to 0.08 at 0.24 and 0.40 at 0.42, where round 2 went
# straight from black at 0.18 to 0.45 at 0.42); from 0.42 up the stops are round 2's, so the
# peak keeps its heat.
lin = ramp(np.clip(t, 0, 1.25), [(0.0, (0, 0, 0)), (0.06, (0, 0, 0)), (0.24, LIN['ember'] * 0.08), (0.42, LIN['ember'] * 0.40), (0.66, LIN['gold'] * 0.72),
                                 (0.86, LIN['cream'] * 0.92), (1.0, LIN['whiteHot']), (1.25, LIN['whiteHot'])])
q = finish(lin)
q[:3] = 0
q[-3:] = 0
log['heat'] = save_webp(q, 'heat', quality=90)
log['heat']['shareOfLobePixelsCreamOrHotter'] = round(float((t[lobe_mask] >= 0.86).mean()), 4)
boxes['gas-a'] = {'box': [CX - gbw / 2, CY - gbh / 2, gbw, gbh]}
boxes['heat'] = dict(boxes['gas-a'])


# ------------------------------------------------------------------ gas-b (veil)
def profile_b(DY, U):
    """gas-b: a thinner, lower-contrast veil with no lane cut: a main sheet just below the
    baseline, a broad faint skirt lower down and one thin streamer band above the cap line.
    Not mirror-symmetric, and not gas-a's lane at the same height."""
    main = 0.80 * np.exp(-0.5 * ((DY - 46.0) / 24.0) ** 2)      # just below the baseline, off the letters
    skirt = 0.42 * np.exp(-0.5 * ((DY - 100.0) / 55.0) ** 2)
    thin = 0.34 * np.exp(-0.5 * ((DY + 58.0) / 12.0) ** 2)
    win = np.clip(1 - (DY / 196.0) ** 2, 0, 1) ** 2
    return (main + skirt + thin) * win


BWt, BHt = 3072, 720
bgw, bgh = 1680.0, 393.75
field_b, prof_b = gas_field(202, BWt, BHt, bgw, bgh, stretch_mid=12.0, stretch_out=5.0, arc_px=6.0, curl_px=5.0,
                            lognorm=0.6, profile=profile_b)
tb = field_b / np.percentile(field_b[prof_b > 0.3 * prof_b.max()], 99.7)
lin = ramp(np.clip(tb, 0, 1.2), [(0.0, (0, 0, 0)), (0.12, LIN['deepRed'] * 0.35), (0.4, LIN['deepRed']),
                                 (0.85, LIN['red']), (1.2, (LIN['red'] * 2 + LIN['ember']) / 3)])
q = finish(lin)
q[:3] = 0
q[-3:] = 0
log['gas-b'] = save_webp(q, 'gas-b', quality=90)
log['gas-b']['mirrorCorr'] = mirror_corr(q)
# how alike the two layers' row profiles are in frame px (two stacked copies of one bar = 1)
prof_a_rows = gasA_q[..., 0].astype(float).mean(1)
prof_b_rows = np.interp(np.linspace(-gbh / 2, gbh / 2, GH), np.linspace(-bgh / 2, bgh / 2, BHt),
                        q[..., 0].astype(float).mean(1), left=0, right=0)
log['gas-b']['rowProfileCorrWithGasA'] = round(float(np.corrcoef(prof_a_rows, prof_b_rows)[0, 1]), 3)
boxes['gas-b'] = {'box': [CX - bgw / 2, CY - bgh / 2, bgw, bgh]}

# ------------------------------------------------------------------ streak
# The anamorphic streak leaves the name instead of striking it through: two wings that start
# at the ends of the word (x 372 and 907 frame px) and grow outwards (the page scales them in x
# from their inner end), and a dim through-line behind the letters: the red fringe with a faint
# core at a quarter of the wings' strength (the video's grey hairline at 21.0 to 21.1 s).
GATE_L, GATE_R = 372.0, 907.0
RAMP = 30.0
SH = 64
VERT = ((np.arange(SH) + 0.5) - SH / 2).astype(np.float32)          # frame px (1 texel = 1 px)
core_v = np.exp(-0.5 * (VERT / 0.7) ** 2)
fringe_v = np.exp(-0.5 * (VERT / 3.0) ** 2)
wide_v = np.exp(-0.5 * (VERT / 10.0) ** 2)
vwin = np.clip(1 - (np.abs(VERT) / (SH / 2 - 2)) ** 2, 0, 1) ** 2


def streak_tex(along_core, along_fringe, whiteness, wide_w=0.20):
    """along_*: (W,) weights along x; whiteness (W,) 1 = white-hot core, 0 = ember core."""
    core_col = (LIN['whiteHot'][None, :] * whiteness[:, None] + LIN['cream'][None, :] * (1 - whiteness[:, None]) * 0.8)
    lin = (core_col[None] * (core_v[:, None, None] * along_core[None, :, None]) +
           LIN['ember'][None, None, :] * (fringe_v[:, None, None] * 0.50 * along_fringe[None, :, None]) +
           LIN['red'][None, None, :] * (wide_v[:, None, None] * wide_w * along_fringe[None, :, None]))
    return lin * vwin[:, None, None]


# wings: box from the gate outwards, 900 frame px long, 1024 texels
WL = 900.0
WT = 1024
d = (np.arange(WT) + 0.5) / WT * WL                                  # frame px from the inner end
gate = smoothstep(2.0, RAMP, d)                                    # 0 for the first 2 px: no edge at the inner end
decay = 0.55 * np.exp(-np.maximum(d - RAMP, 0) / 170.0) + 0.45 * np.exp(-np.maximum(d - RAMP, 0) / 560.0)
ends = np.clip(1 - (d / (WL - 12)) ** 4, 0, 1) ** 2
along = gate * decay * ends
white = np.clip(1 - d / 700.0, 0, 1) ** 0.7
lin_r = streak_tex(along, along, white)
q = finish(lin_r, 1)
q[:, 0] = 0
log['streak-r'] = save_webp(q, 'streak-r', lossless=True)
q = np.ascontiguousarray(q[:, ::-1])
log['streak-l'] = save_webp(q, 'streak-l', lossless=True)
boxes['streak-r'] = {'box': [GATE_R, CY - SH / 2, WL, SH], 'origin': [GATE_R, CY]}
boxes['streak-l'] = {'box': [GATE_L - WL, CY - SH / 2, WL, SH], 'origin': [GATE_L, CY]}

# through-line behind the letters: fixed (never scaled), fades out over the wings' ramp
CL0, CL1 = GATE_L - RAMP - 10, GATE_R + RAMP + 10
CT = 768
xc = CL0 + (np.arange(CT) + 0.5) / CT * (CL1 - CL0)
inside = smoothstep(GATE_L - RAMP, GATE_L, xc) * (1 - smoothstep(GATE_R, GATE_R + RAMP, xc))
lin_c = streak_tex(0.25 * inside, 0.85 * inside, np.full(CT, 0.6, np.float32), wide_w=0.08)
q = finish(lin_c, 1)
log['streak-core'] = save_webp(q, 'streak-core', lossless=True)
boxes['streak-core'] = {'box': [CL0, CY - SH / 2, CL1 - CL0, SH]}

# ------------------------------------------------------------------ bloom
# Warm light hugging the lettering: the traced letters blurred at several radii. Blue-poor:
# white-hot only in a core of 2 px or less, then cream, gold and ember, plus a horizontal smear.
BW_, BH_ = 2048, 640
bbw, bbh = 1180.0, 368.75               # frame px (0.576 frame px per texel)
bbox = [CX - bbw / 2, CY - bbh / 2, bbw, bbh]
m = wordmark_mask(bbox, BW_, BH_)
px = BW_ / bbw                          # texels per frame px


def blur(img, sx, sy=None):
    return cv2.GaussianBlur(img, (0, 0), sigmaX=sx * px, sigmaY=(sy if sy is not None else sx) * px)


comps = [(blur(m, 0.9), LIN['whiteHot'], 0.20), (blur(m, 2.6), LIN['cream'], 0.20), (blur(m, 6.0), (LIN['gold'] * 0.6 + LIN['cream'] * 0.4), 0.45),
         (blur(m, 13.0), (LIN['gold'] * 0.6 + LIN['cream'] * 0.4), 0.85), (blur(m, 26.0), LIN['ember'], 0.18), (blur(m, 60.0), LIN['red'], 0.16),
         (blur(m, 46.0, 3.0), (LIN['gold'] + LIN['ember']) / 2, 0.20)]
lin = sum(c[None, None, :] * (b / b.max() * w)[..., None] for b, c, w in comps)
yy, xx = np.mgrid[0:BH_, 0:BW_]
uu = (xx + 0.5) / BW_ * 2 - 1
vv = (yy + 0.5) / BH_ * 2 - 1
win = np.clip(1 - (uu / 0.97) ** 6, 0, 1) * np.clip(1 - (vv / 0.95) ** 2, 0, 1) ** 2
q = finish(lin * win[..., None], 3)
log['bloom'] = save_webp(q, 'bloom')
# blue-poorness outside 2 px of the letters
far = cv2.dilate((m > 0.02).astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (int(4 * px) | 1, int(4 * px) | 1))) == 0
qq = q.astype(float)
lit = far & (qq[..., 0] > 40)
log['bloom']['maxBoverR_beyond2px'] = round(float((qq[..., 2][lit] / qq[..., 0][lit]).max()), 3)
log['bloom']['p99BoverR_beyond2px'] = round(float(np.percentile(qq[..., 2][lit] / qq[..., 0][lit], 99)), 3)
boxes['bloom'] = {'box': bbox}

# ------------------------------------------------------------------ flare (finale)
# The point of light the name was born from (video 20.50 s): a round white core with a soft
# round glow, inside a lens-shaped light (sigma 240 x 46 frame px) with a long tail; white core,
# cream, then a red skirt. In the finale it grows from the name's centre and swallows the word.
FW_, FH_ = 1024, 384
fbw, fbh = 2000.0, 750.0
y, x = np.mgrid[0:FH_, 0:FW_].astype(np.float32)
dx = ((x + 0.5) / FW_ - 0.5) * fbw
dy = ((y + 0.5) / FH_ - 0.5) * fbh
lens = np.exp(-0.5 * ((dx / 240.0) ** 2 + (dy / 46.0) ** 2))
tail = (1 + (dx / 240.0) ** 2 + (dy / 46.0) ** 2) ** -1.4
rr = np.sqrt(dx ** 2 + dy ** 2)
point = np.exp(-0.5 * (rr / 16.0) ** 2)
halo = np.exp(-0.5 * (rr / 120.0) ** 2)
win = np.clip(1 - ((dx / (fbw / 2 - 8)) ** 2 + (dy / (fbh / 2 - 8)) ** 2), 0, 1) ** 2
# round 3: the white part is narrower (lens^6) and the lens is cream-gold (towards #f4cc8a), so
# where it lies over the red gas at the sides it reads gold-cream, not peach.
# round 4 (critic, round 3; the critic's recipe as given): every DIM part of the flare is red.
# Dim cream on black is brown: the round-3 flare laid a sepia haze over the black frame from
# about 730 to 930 ms of the finale (up to 48 % of the frame by the critic's brown rule). Now the
# white core is unchanged (whiteHot x (0.9 lens^6 + point)); the lens and the round halo are
# coloured by their own value (red #e0260e when dim, orange #ff7a2e in the middle, cream-gold
# only where they are bright, interpolated in linear light); the long tail is pure red.
CREAM_GOLD = LIN['cream'] * 0.75 + LIN['gold'] * 0.25
lens_col = ramp(lens, [(0.0, LIN['hotRed']), (0.15, LIN['hotRed']), (0.5, LIN['orange']), (0.9, CREAM_GOLD), (1.0, CREAM_GOLD)])
halo_col = ramp(halo, [(0.0, LIN['hotRed']), (0.35, LIN['hotRed']), (0.75, LIN['orange']), (1.0, CREAM_GOLD)])
lin = (LIN['whiteHot'][None, None] * (0.9 * lens ** 6 + point)[..., None] +
       lens_col * (0.6 * lens)[..., None] +
       LIN['hotRed'][None, None] * (0.22 * tail + 0.12 * tail ** 0.7)[..., None] +
       halo_col * (0.10 * halo)[..., None]) * win[..., None]
q = finish(lin, 3)
log['flare'] = save_webp(q, 'flare')
boxes['flare'] = {'box': [CX - fbw / 2, CY - fbh / 2, fbw, fbh]}

# ------------------------------------------------------------------ grain
# Fine static noise tile, grey around 128 (neutral for soft-light), lossless PNG.
G = 256
g = noise(G, G, 0.0, seed=7, kmin=0.0)            # white noise, periodic by construction
g = np.clip(128 + 38 * g, 0, 255).astype(np.uint8)
Image.fromarray(g, 'L').save(f'{INTRO}/grain.png', optimize=True)
log['grain'] = {'file': 'grain.png', 'size': [G, G], 'bytes': os.path.getsize(f'{INTRO}/grain.png'),
                'mean': round(float(g.mean()), 2), 'std': round(float(g.std()), 2)}

# old round-1 file that no longer exists in the look
if os.path.exists(f'{INTRO}/streak.webp'):
    os.remove(f'{INTRO}/streak.webp')

log['plate'] = {'file': 'plate.png', 'bytes': os.path.getsize(f'{INTRO}/plate.png')}
log['totalTextureBytes'] = sum(v['bytes'] for v in log.values() if isinstance(v, dict) and 'bytes' in v)
save_json(f'{WORK}/frames/texture_boxes.json', {k: {kk: [round(b, 2) for b in vv] for kk, vv in v.items()} for k, v in boxes.items()})
save_json(f'{WORK}/logs/07_textures.json', log)

# a contact sheet of the textures for the log (each scaled to 1600 px wide, on dark grey)
tiles = []
for name in ('ember', 'gas-a', 'heat', 'gas-b', 'streak-l', 'streak-core', 'streak-r', 'bloom', 'flare'):
    im = Image.open(f'{INTRO}/{name}.webp').convert('RGB')
    h = max(24, round(im.height * 1600 / im.width))
    tiles.append(im.resize((1600, h), Image.LANCZOS))
S = Image.new('RGB', (1600, sum(t.height + 8 for t in tiles)), (40, 40, 60))
yy = 0
for t_ in tiles:
    S.paste(t_, (0, yy))
    yy += t_.height + 8
S.save(f'{WORK}/tmp/textures-sheet.png')
print(json.dumps(log, indent=1))
