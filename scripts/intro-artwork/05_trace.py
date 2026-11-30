"""C. Trace the lettering MIXANTIR from the plate into public/brand/wordmark.svg.

What the pixels say (see logs/05_trace.json and the report): each letter is a
crisp, saturated white core (255) with a separate soft halo around it. Next to
the letter edge the halo sits at about 135..180, so the plain half-brightness
level (127.5) lies inside the halo, about 2.5 px outside the letter horizontally
and 0.5 px vertically; a trace there would be some 55 % bolder than the
letters. The trace therefore follows the letter's own edge: the contour where
a pixel is half covered by the core, i.e. where the value crosses the midpoint
between the local halo and the core: T = (halo + 255) / 2 (halo estimated
locally by normalised convolution of the pixels away from the core).

Steps: upscale x4 (bicubic) -> sub-pixel contours of (plate - T) at 0 ->
straight runs (total least squares) -> snap: near-vertical runs vertical,
near-horizontal runs horizontal, tops/bottoms to one cap line and one baseline,
paired stem edges to one stem width -> corners as line intersections (acute
joins that the glow fills stay sharp: that is the font), other joins and the
R's bowl as cubic Beziers fitted with fixed end tangents -> one <path> per
letter. Writes public/brand/wordmark.svg, logs/05_trace.json and
frames/wordmark_geom.json (letter boxes for look.json; 08_look.py puts the paths there too).
The SVG's ids carry the neutral prefix mx-; its comment names the look table,
src/intro/data/look.json.
"""
import json
import math

import cv2
import numpy as np
from skimage import measure

from common import BRAND, WORK, save_json

S = 4                      # upscale factor for the contours
X0, Y0, X1, Y1 = 366, 326, 906, 397  # crop around the letters (frame px)
LINE_TOL = 0.22            # max deviation of a straight run (frame px)
RDP_TOL = 0.16             # polygon simplification tolerance (frame px)
MERGE_DEG = 4.0            # neighbouring runs closer than this in direction merge
CURVE_SEG = 6.0            # straight pieces shorter than this, turning gently, form a curve (the R's bowl)
CURVE_SAG = 0.18           # a short run bowed more than this is part of a curve
RIGHT_TOL = 1.2            # near-right-angle corners are sharp when the intersection is this close
LINE_MIN = 2.2             # shortest straight run (frame px)
SNAP_DEG = 3.0             # snap to vertical/horizontal within this angle
SHARP_TOL = 0.45           # a corner is sharp if the intersection is this close to the contour
ACUTE_DEG = 70.0           # interior angles below this are sharp in the font (the glow fills or rounds them)
BEZ_TOL = 0.25              # max distance of a fitted curve from the traced points (frame px); tighter fits follow the glow's noise

plate = np.load(f'{WORK}/frames/plate_f32.npy').astype(np.float64)


# ---------------------------------------------------------------- level map
def halo_map(img):
    core = img > 230
    near = cv2.dilate(core.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
    w = (~near).astype(np.float64)
    num = cv2.GaussianBlur(img * w, (0, 0), 2.5)
    den = cv2.GaussianBlur(w, (0, 0), 2.5)
    halo = np.where(den > 1e-3, num / np.maximum(den, 1e-3), 0)
    # fill what is still unknown (deep inside letters) with a wide average
    num2 = cv2.GaussianBlur(img * w, (0, 0), 6)
    den2 = cv2.GaussianBlur(w, (0, 0), 6)
    halo2 = num2 / np.maximum(den2, 1e-6)
    halo = np.where(den > 0.05, halo, halo2)
    return halo


crop = plate[Y0:Y1, X0:X1]
halo = halo_map(plate)[Y0:Y1, X0:X1]
T = np.clip((halo + 255.0) / 2.0, 185, 235)
up = cv2.resize(crop, None, fx=S, fy=S, interpolation=cv2.INTER_CUBIC)
Tup = cv2.resize(T, None, fx=S, fy=S, interpolation=cv2.INTER_CUBIC)
field = up - Tup
np.save(f'{WORK}/frames/trace_field.npy', np.stack([up, Tup]).astype(np.float32))


def to_frame(c):
    """find_contours (row, col) on the x4 grid -> frame coordinates (x, y), pixel edges at integers."""
    return np.stack([X0 + (c[:, 1] + 0.5) / S, Y0 + (c[:, 0] + 0.5) / S], axis=1)


raw = [to_frame(c) for c in measure.find_contours(field, 0.0)]
raw = [c for c in raw if len(c) > 20 and np.allclose(c[0], c[-1])]


def area(poly):
    x, y = poly[:, 0], poly[:, 1]
    return 0.5 * np.sum(x * np.roll(y, -1) - np.roll(x, -1) * y)


# Outer contours = letters, sorted left to right; holes go to the letter that contains them.
# find_contours walks letters (high values) one way round and counters the other way.
outers = sorted([c for c in raw if area(c) > 150], key=lambda c: c[:, 0].min())
holes = [c for c in raw if area(c) < -4]
assert len(outers) == 8, f'expected 8 letters, got {len(outers)}'
NAMES = list('MIXANTIR')
letters = []
for name, o in zip(NAMES, outers):
    hs = [h for h in holes if o[:, 0].min() < h[:, 0].mean() < o[:, 0].max()]
    letters.append({'name': name, 'contours': [o] + hs})


# ---------------------------------------------------------------- straight runs
def resample(poly, step=0.05):
    poly = poly[:-1] if np.allclose(poly[0], poly[-1]) else poly
    closed = np.vstack([poly, poly[:1]])
    seg = np.linalg.norm(np.diff(closed, axis=0), axis=1)
    s = np.r_[0, np.cumsum(seg)]
    n = max(int(s[-1] / step), 8)
    t = np.linspace(0, s[-1], n, endpoint=False)
    return np.stack([np.interp(t, s, closed[:, 0]), np.interp(t, s, closed[:, 1])], axis=1)


def tls(points):
    c = points.mean(axis=0)
    _, _, vt = np.linalg.svd(points - c)
    d = vt[0]
    n = np.array([-d[1], d[0]])
    dev = np.abs((points - c) @ n)
    return c, d, dev.max()


def rdp(points, tol):
    """Ramer-Douglas-Peucker on an open polyline; returns kept indices."""
    keep = [0, len(points) - 1]
    stack = [(0, len(points) - 1)]
    while stack:
        a, b = stack.pop()
        if b - a < 2:
            continue
        p, q = points[a], points[b]
        d = q - p
        L = np.linalg.norm(d)
        seg = points[a + 1:b]
        if L < 1e-9:
            dist = np.linalg.norm(seg - p, axis=1)
        else:
            dist = np.abs(d[0] * (seg[:, 1] - p[1]) - d[1] * (seg[:, 0] - p[0])) / L
        i = int(np.argmax(dist))
        if dist[i] > tol:
            m = a + 1 + i
            keep.append(m)
            stack += [(a, m), (m, b)]
    return sorted(set(keep))


def turn(d1, d2):
    return math.degrees(math.atan2(d1[0] * d2[1] - d1[1] * d2[0], d1 @ d2))


def contiguous_run(dist, i, j, tol):
    """Longest run of consecutive points within tol that contains i..j (no wrap)."""
    ok = dist <= tol
    if not ok[i:j + 1].all():
        return None
    a, b = i, j
    while a > 0 and ok[a - 1]:
        a -= 1
    while b < len(ok) - 1 and ok[b + 1]:
        b += 1
    return a, b + 1


def find_runs(pts):
    """Straight runs on a closed, uniformly sampled contour, longest first.

    The halo's fine horizontal streaks make the traced edge wiggle by up to about
    0.2 px, so lines are found RANSAC-style: a candidate line through two contour
    points, its longest contiguous run of points within LINE_TOL, refit by total
    least squares, keep the longest; repeat on the unused points. A chain of
    three or more short lines turning gently the same way is a curve (the R's
    bowl): those are handed to the Bezier fit."""
    n = len(pts)
    k = 8
    d1 = np.roll(pts, -k, 0) - pts
    d0 = pts - np.roll(pts, k, 0)
    ang = np.abs(np.arctan2(d0[:, 0] * d1[:, 1] - d0[:, 1] * d1[:, 0], (d0 * d1).sum(1)))
    start = int(np.argmax(ang))
    pts = np.roll(pts, -start, axis=0)
    step = float(np.linalg.norm(pts[1] - pts[0]))
    min_pts = int(LINE_MIN / step)
    used = np.zeros(n, bool)
    runs = []
    while True:
        best = None
        for span in (min_pts, 2 * min_pts, 4 * min_pts, 8 * min_pts):
            for i in range(0, n - span, max(2, min_pts // 5)):
                j = i + span
                if used[i:j + 1].any():
                    continue
                p, q = pts[i], pts[j]
                d = (q - p) / max(np.linalg.norm(q - p), 1e-9)
                nrm = np.array([-d[1], d[0]])
                dist = np.abs((pts - p) @ nrm)
                dist[used] = 1e9
                r = contiguous_run(dist, i, j, LINE_TOL)
                if r and (best is None or r[1] - r[0] > best[1] - best[0]):
                    best = r
        if best is None or best[1] - best[0] < min_pts:
            break
        a, b = best
        # refit and regrow once with the least-squares line
        c, d, _ = tls(pts[a:b])
        nrm = np.array([-d[1], d[0]])
        dist = np.abs((pts - c) @ nrm)
        dist[used] = 1e9
        mid = (a + b) // 2
        r = contiguous_run(dist, mid, mid, LINE_TOL) or (a, b)
        a, b = min(a, r[0]), max(b, r[1])
        used[a:b] = True
        runs.append([a, b])
    runs.sort()
    # curves: chains of >= 3 short lines turning gently the same way
    dirs = []
    for a, b in runs:
        _, d, _ = tls(pts[a:b])
        if d @ (pts[b - 1] - pts[a]) < 0:
            d = -d
        dirs.append(d)
    lens = [float(np.linalg.norm(pts[b - 1] - pts[a])) for a, b in runs]
    m = len(runs)
    curve = np.zeros(m, bool)
    i = 0
    while i < m - 1:
        j = i
        sign = None
        while j < m - 1 and lens[j] < CURVE_SEG and lens[j + 1] < CURVE_SEG:
            t = turn(dirs[j], dirs[j + 1])
            if not (3 < abs(t) < 40) or (sign is not None and np.sign(t) != sign):
                break
            sign = np.sign(t)
            j += 1
        if j - i + 1 >= 3:
            curve[i:j + 1] = True
        i = j + 1 if j > i else i + 1
    return pts, [tuple(r) for r, cv in zip(runs, curve) if not cv]


def snap_line(c, d, length=99.0):
    ang = math.degrees(math.atan2(d[1], d[0])) % 180
    tol = SNAP_DEG if length >= 5 else 8.0   # short flats (the A's apex) wobble more
    if abs(ang - 90) < tol:
        return c, np.array([0.0, math.copysign(1.0, d[1]) if d[1] else 1.0]), 'v'
    if ang < tol or ang > 180 - tol:
        return c, np.array([math.copysign(1.0, d[0]) if d[0] else 1.0, 0.0]), 'h'
    return c, d / np.linalg.norm(d), 'd'


def intersect(c1, d1, c2, d2):
    m = np.array([d1, -d2]).T
    if abs(np.linalg.det(m)) < 1e-9:
        return None
    t = np.linalg.solve(m, c2 - c1)
    return c1 + t[0] * d1


def project(p, c, d):
    return c + ((p - c) @ d) * d


def bezier(p0, p1, p2, p3, t):
    t = t[:, None]
    return ((1 - t) ** 3) * p0 + 3 * ((1 - t) ** 2) * t * p1 + 3 * (1 - t) * t * t * p2 + t ** 3 * p3


def fit_bezier(points, p0, t0, p3, t3):
    """Cubic from p0 (tangent t0) to p3 (arriving with tangent t3) through points: handle lengths by least squares."""
    if len(points) < 3:
        L = np.linalg.norm(p3 - p0) / 3
        return [p0, p0 + t0 * L, p3 - t3 * L, p3], 0.0
    seg = np.linalg.norm(np.diff(points, axis=0), axis=1)
    u = np.r_[0, np.cumsum(seg)]
    u = u / u[-1] if u[-1] > 0 else np.linspace(0, 1, len(points))
    for _ in range(6):   # Schneider: refine the parameters by Newton steps
        b0 = (1 - u) ** 3 + 3 * (1 - u) ** 2 * u
        b3 = 3 * (1 - u) * u * u + u ** 3
        A1 = (3 * (1 - u) ** 2 * u)[:, None] * t0
        A2 = -(3 * (1 - u) * u * u)[:, None] * t3
        base = b0[:, None] * p0 + b3[:, None] * p3
        r = points - base
        M = np.array([[np.sum(A1 * A1), np.sum(A1 * A2)], [np.sum(A1 * A2), np.sum(A2 * A2)]])
        v = np.array([np.sum(A1 * r), np.sum(A2 * r)])
        try:
            a1, a2 = np.linalg.solve(M, v)
        except np.linalg.LinAlgError:
            a1 = a2 = np.linalg.norm(p3 - p0) / 3
        L = np.linalg.norm(p3 - p0)
        a1 = float(np.clip(a1, 0.05 * L, 1.2 * L))
        a2 = float(np.clip(a2, 0.05 * L, 1.2 * L))
        ctrl = [p0, p0 + a1 * t0, p3 - a2 * t3, p3]
        # Newton update of u
        q = bezier(*ctrl, u)
        d1 = 3 * ((1 - u[:, None]) ** 2 * (ctrl[1] - ctrl[0]) + 2 * (1 - u[:, None]) * u[:, None] * (ctrl[2] - ctrl[1]) + u[:, None] ** 2 * (ctrl[3] - ctrl[2]))
        d2 = 6 * ((1 - u[:, None]) * (ctrl[2] - 2 * ctrl[1] + ctrl[0]) + u[:, None] * (ctrl[3] - 2 * ctrl[2] + ctrl[1]))
        num = np.sum((q - points) * d1, axis=1)
        den = np.sum(d1 * d1, axis=1) + np.sum((q - points) * d2, axis=1)
        u = np.clip(u - np.where(np.abs(den) > 1e-9, num / den, 0), 0, 1)
        u[0], u[-1] = 0, 1
    q = bezier(*ctrl, np.linspace(0, 1, 400))
    err = max(np.min(np.linalg.norm(q - p, axis=1)) for p in points)
    return ctrl, float(err)


def line_from(pts, a, b):
    seg = pts[a:b]
    trim = min(6, (b - a) // 6)   # 0.3 px off each end: corners are blurred
    c, d, dev = tls(seg[trim:len(seg) - trim] if len(seg) > 2 * trim + 4 else seg)
    if d @ (seg[-1] - seg[0]) < 0:
        d = -d
    c, d, kind = snap_line(c, d, float(np.linalg.norm(seg[-1] - seg[0])))
    return {'a': a, 'b': b, 'c': c, 'd': d, 'kind': kind, 'len': float(np.linalg.norm(seg[-1] - seg[0])), 'dev': float(dev)}


def interior_deg(l1, l2):
    return math.degrees(math.acos(float(np.clip(-(l1['d'] @ l2['d']), -1, 1))))


def sagitta(pts, ln):
    """Bow of a run: quadratic fit of its residuals across the line, peak to chord (px)."""
    seg = pts[ln['a']:ln['b']]
    cut = len(seg) // 7          # the ends run into blurred corners
    seg = seg[cut:len(seg) - cut]
    u = (seg - ln['c']) @ ln['d']
    r = (seg - ln['c']) @ np.array([-ln['d'][1], ln['d'][0]])
    if len(u) < 10:
        return 0.0
    a = np.polyfit(u, r, 2)[0]
    half = (u.max() - u.min()) / 2
    return float(abs(a) * half * half)


def tidy(pts, lines):
    """Merge collinear neighbours; drop short pieces sitting between two gentle joins (curve material)."""
    changed = True
    while changed and len(lines) > 2:
        changed = False
        for i in range(len(lines) - 1):
            l1, l2 = lines[i], lines[i + 1]
            off = abs((l2['c'] - l1['c']) @ np.array([-l1['d'][1], l1['d'][0]]))
            if interior_deg(l1, l2) > 168 and (off < 0.35 or min(l1['len'], l2['len']) < 5):
                lines[i] = line_from(pts, l1['a'], l2['b'])
                del lines[i + 1]
                changed = True
                break
        if changed:
            continue
        k = len(lines)
        for i in range(k):
            if lines[i]['kind'] == 'd' and lines[i]['len'] < 15 and sagitta(pts, lines[i]) > CURVE_SAG:
                del lines[i]
                changed = True
                break
        if changed:
            continue
        for i in range(k):
            ln = lines[i]
            before, after = interior_deg(lines[i - 1], ln), interior_deg(ln, lines[(i + 1) % k])
            gentle_b, gentle_a = 128 <= before < 178, 128 <= after < 178
            if (ln['len'] < CURVE_SEG and gentle_b and gentle_a) or (ln['kind'] == 'd' and ln['len'] < 8 and (gentle_b or gentle_a)):
                del lines[i]
                changed = True
                break
    return lines


# ---------------------------------------------------------------- per contour
contour_models = []
for L in letters:
    L['models'] = []
    for ci, poly in enumerate(L['contours']):
        pts, runs = find_runs(resample(poly))
        lines = [line_from(pts, a, b) for a, b in runs]
        lines = tidy(pts, lines)
        L['models'].append({'pts': pts, 'lines': lines, 'hole': ci > 0})

# Global cap line and baseline from the horizontal runs at the top and bottom.
tops, bottoms = [], []
for L in letters:
    o = L['models'][0]
    ymin, ymax = o['pts'][:, 1].min(), o['pts'][:, 1].max()
    for ln in o['lines']:
        if ln['kind'] == 'h' and ln['len'] > 3:
            if abs(ln['c'][1] - ymin) < 1.0:
                tops.append(ln['c'][1])
            if abs(ln['c'][1] - ymax) < 1.0:
                bottoms.append(ln['c'][1])
CAP, BASE = float(np.median(tops)), float(np.median(bottoms))
for L in letters:
    for m in L['models']:
        for ln in m['lines']:
            if ln['kind'] == 'h' and abs(ln['c'][1] - CAP) < 1.0:
                ln['c'] = np.array([ln['c'][0], CAP])
            if ln['kind'] == 'h' and abs(ln['c'][1] - BASE) < 1.0:
                ln['c'] = np.array([ln['c'][0], BASE])

# Stems: pair vertical edges of one letter 6..13 px apart with overlapping spans.
stem_pairs = []
for L in letters:
    o = L['models'][0]
    vs = [ln for ln in o['lines'] if ln['kind'] == 'v' and ln['len'] > 8]
    for i, l1 in enumerate(vs):
        for l2 in vs[i + 1:]:
            gap = abs(l1['c'][0] - l2['c'][0])
            y1 = sorted([o['pts'][l1['a'], 1], o['pts'][l1['b'] - 1, 1]])
            y2 = sorted([o['pts'][l2['a'], 1], o['pts'][l2['b'] - 1, 1]])
            overlap = min(y1[1], y2[1]) - max(y1[0], y2[0])
            if 6 < gap < 13 and overlap > 8 and l1['d'][1] * l2['d'][1] < 0:
                stem_pairs.append((L['name'], l1, l2))
widths = [abs(a['c'][0] - b['c'][0]) for _, a, b in stem_pairs]
# One width per family: the plain stems of I, T and R agree within 0.05 px; M and N have
# thinner verticals (a usual optical correction next to heavy diagonal joins), kept as measured
# but made equal within the letter.
FAMILY = {'I': 'plain', 'T': 'plain', 'R': 'plain', 'M': 'M', 'N': 'N'}
fam_w = {}
for (name, a, b), w in zip(stem_pairs, widths):
    fam_w.setdefault(FAMILY.get(name, name), []).append(w)
fam_w = {k: float(np.median(v)) for k, v in fam_w.items()}
STEM = fam_w.get('plain')
for name, a, b in stem_pairs:
    w = fam_w[FAMILY.get(name, name)]
    mid = (a['c'][0] + b['c'][0]) / 2
    left, right = (a, b) if a['c'][0] < b['c'][0] else (b, a)
    left['c'] = np.array([mid - w / 2, left['c'][1]])
    right['c'] = np.array([mid + w / 2, right['c'][1]])


# ---------------------------------------------------------------- assemble paths
def build(model):
    pts, lines = model['pts'], model['lines']
    n = len(pts)
    segs = []   # list of ('L', p) or ('C', c1, c2, p)
    joins = []
    verts = []
    k = len(lines)
    # endpoints for each line, decided by its joins
    starts = [None] * k
    ends = [None] * k
    curves = [None] * k   # curve after line i
    for i in range(k):
        l1, l2 = lines[i], lines[(i + 1) % k]
        lo, hi = l1['b'] - 1, l2['a'] if l2['a'] >= l1['b'] - 1 else l2['a'] + n
        jpts = pts[np.arange(lo, hi + 1) % n]
        cosang = float(np.clip(-(l1['d'] @ l2['d']), -1, 1))
        interior = math.degrees(math.acos(cosang))   # angle between the two edges at the corner
        P = intersect(l1['c'], l1['d'], l2['c'], l2['d'])
        dist = float(np.min(np.linalg.norm(jpts - P, axis=1))) if P is not None else 1e9
        arc = float(np.sum(np.linalg.norm(np.diff(jpts, axis=0), axis=1))) if len(jpts) > 1 else 0.0
        # Right angles are sharp in the font (the corner pixels show it: a plain product of the two
        # edge coverages); the contour of the upscaled image rounds them by about 1 px. Acute joins the
        # glow fills are sharp too. Everything else is sharp only if the contour really goes there.
        sharp = P is not None and interior < 128 and (
            dist <= SHARP_TOL
            or (60 <= interior <= 120 and dist < RIGHT_TOL and arc < 4)
            or (interior < ACUTE_DEG and dist < 3.5 and arc < 6))
        if sharp and (P[1] < CAP - 0.05 or P[1] > BASE + 0.05):
            # a point that would poke above the cap line or below the baseline is cut flat there (the A's apex)
            yc = CAP if P[1] < CAP else BASE
            e = l1['c'] + ((yc - l1['c'][1]) / l1['d'][1]) * l1['d']
            s_ = l2['c'] + ((yc - l2['c'][1]) / l2['d'][1]) * l2['d']
            ends[i] = e
            starts[(i + 1) % k] = s_
            curves[i] = [('L', s_)]
            joins.append({'kind': 'flat', 'interior': round(interior, 1), 'dist': round(dist, 3), 'arc': round(arc, 2), 'width': round(float(np.linalg.norm(s_ - e)), 3)})
        elif sharp:
            ends[i] = P
            starts[(i + 1) % k] = P
            joins.append({'kind': 'sharp', 'interior': round(interior, 1), 'dist': round(dist, 3), 'arc': round(arc, 2),
                          'at': [round(float(P[0]), 3), round(float(P[1]), 3)]})
        else:
            # A curve that meets a line at a corner (the R's bowl meeting its leg) keeps its own
            # tangent there instead of bending into the line's direction.
            # (A rounded transition turns gradually: near its end it already runs almost along the
            # line. A corner still runs at a large angle there.)
            N = len(jpts)
            t0, t3 = l1['d'], l2['d']
            corner_in = corner_out = False
            if N > 200:   # only long curves (the bowl); small rounded corners never qualify
                tin = jpts[-1 - N // 20] - jpts[-1 - N // 5]
                tin = tin / np.linalg.norm(tin)
                if abs(turn(tin, l2['d'])) > 40:
                    t3, corner_in = tin, True
                tout = jpts[N // 5] - jpts[N // 20]
                tout = tout / np.linalg.norm(tout)
                if abs(turn(l1['d'], tout)) > 40:
                    t0, corner_out = tout, True
            # Elsewhere start the curve a little inside the line's run (up to 1.5 px, at most a
            # quarter of the run): where a run ends, the contour has already begun to turn.
            b1 = 0 if corner_out else min(30, (l1['b'] - l1['a']) // 4)
            a2 = 0 if corner_in else min(30, (l2['b'] - l2['a']) // 4)
            jpts = pts[np.arange(lo - b1, hi + a2 + 1) % n]
            e = project(jpts[0], l1['c'], l1['d'])
            s = project(jpts[-1], l2['c'], l2['d'])
            ends[i] = e
            # smooth the traced points along the curve (sigma 0.4 px): the halo's streaks make them wiggle
            from scipy.ndimage import gaussian_filter1d
            sm = np.stack([gaussian_filter1d(jpts[:, 0], 8, mode='nearest'), gaussian_filter1d(jpts[:, 1], 8, mode='nearest')], 1) if len(jpts) > 40 else jpts
            pieces, err = fit_split(sm, e, t0, s, t3)
            starts[(i + 1) % k] = s
            curves[i] = [('C', c[1], c[2], c[3]) for c in pieces]
            joins.append({'kind': 'curve', 'interior': round(interior, 1), 'dist': round(dist, 3), 'arc': round(arc, 2), 'fitErr': round(err, 3), 'pieces': len(pieces)})
    for i in range(k):
        verts.append(starts[i])
        segs.append(('L', ends[i]))
        if curves[i] is not None:
            segs.extend(curves[i])
    return starts[0], segs, joins


def fit_split(points, p0, t0, p3, t3, depth=0):
    """Cubic fit with fixed end tangents, split at the worst point while the error exceeds BEZ_TOL."""
    ctrl, err = fit_bezier(points, p0, t0, p3, t3)
    edge = int(3.0 / 0.05)            # no piece shorter than 3 px
    if err <= BEZ_TOL or len(points) < 2 * edge + 2 or depth > 2:
        return [ctrl], err
    # Split like a type designer: at an extremum (tangent exactly horizontal or vertical) near the
    # middle; only if there is none, at the worst point.
    tang = np.gradient(points, axis=0)
    cand = [i for i in range(edge, len(points) - edge)
            if np.sign(tang[i - 1, 0]) != np.sign(tang[i, 0]) or np.sign(tang[i - 1, 1]) != np.sign(tang[i, 1])]
    if cand:
        k = min(cand, key=lambda i: abs(i - len(points) / 2))
        tm = tang[k] / np.linalg.norm(tang[k])
        tm = np.array([0.0, np.sign(tm[1])]) if abs(tm[1]) > abs(tm[0]) else np.array([np.sign(tm[0]), 0.0])
    else:
        q = bezier(*ctrl, np.linspace(0, 1, 400))
        dists = [np.min(np.linalg.norm(q - p, axis=1)) for p in points]
        k = int(np.clip(np.argmax(dists), edge, len(points) - edge - 1))
        tm = points[k + 6] - points[k - 6]
        tm = tm / np.linalg.norm(tm)
    a, ea = fit_split(points[:k + 1], p0, t0, points[k], tm, depth + 1)
    b, eb = fit_split(points[k:], points[k], tm, p3, t3, depth + 1)
    return a + b, max(ea, eb)


def fmt(v):
    return f'{v:.3f}'.rstrip('0').rstrip('.')


paths, geom = [], {'letters': []}
ALL = []
for L in letters:
    d_parts = []
    lj = []
    for m in L['models']:
        start, segs, joins = build(m)
        lj.append(joins)
        cmd = [f'M{fmt(start[0])} {fmt(start[1])}']
        for s in segs:
            if s[0] == 'L':
                cmd.append(f'L{fmt(s[1][0])} {fmt(s[1][1])}')
            else:
                cmd.append('C' + ' '.join(f'{fmt(p[0])} {fmt(p[1])}' for p in s[1:]))
        cmd.append('Z')
        d_parts.append(''.join(cmd))
        m['segs'] = segs
        m['start'] = start
    L['d'] = ''.join(d_parts)
    L['joins'] = lj

# Bounds of the vector shapes (sample the curves)
def shape_points(m):
    out = [m['start']]
    cur = m['start']
    for s in m['segs']:
        if s[0] == 'L':
            out.append(s[1])
            cur = s[1]
        else:
            q = bezier(cur, s[1], s[2], s[3], np.linspace(0, 1, 30))
            out.extend(q)
            cur = s[3]
    return np.array(out)


for L in letters:
    sp = np.vstack([shape_points(m) for m in L['models']])
    L['x0'], L['x1'] = float(sp[:, 0].min()), float(sp[:, 0].max())
    L['y0'], L['y1'] = float(sp[:, 1].min()), float(sp[:, 1].max())
BX = math.floor(min(L['x0'] for L in letters) * 1000) / 1000
BX1 = math.ceil(max(L['x1'] for L in letters) * 1000) / 1000
BY = min(CAP, min(L['y0'] for L in letters))
BY1 = max(BASE, max(L['y1'] for L in letters))
BW, BH = BX1 - BX, BY1 - BY

# Write the SVG in local coordinates (origin at the box corner) so the page can place it with the box.
def shift_d(d):
    import re
    nums = re.findall(r'[MLCZ]|-?\d+\.?\d*', d)
    out, cmd, idx = [], None, 0
    for tok in nums:
        if tok in 'MLCZ':
            cmd = tok
            out.append(tok)
            idx = 0
            continue
        v = float(tok) - (BX if idx % 2 == 0 else BY)
        out.append(fmt(v) + ' ')
        idx += 1
    return ''.join(out).replace(' M', 'M').replace(' L', 'L').replace(' C', 'C').replace(' Z', 'Z').strip()


svg = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %s %s" width="%s" height="%s" fill="currentColor" role="img" aria-labelledby="mx-wordmark-title">' % (fmt(BW), fmt(BH), fmt(BW), fmt(BH)),
       '  <title id="mx-wordmark-title">Mixantir</title>',
       '  <!-- Traced from the title card of the opening video (public/intro/plate.png). One unit = one video pixel; this box sits at x %s, y %s of the 1276x720 frame (see src/intro/data/look.json). -->' % (fmt(BX), fmt(BY))]
for L in letters:
    svg.append(f'  <path data-letter="{L["name"]}" fill-rule="evenodd" d="{shift_d(L["d"])}"/>')
svg.append('</svg>')
import os
os.makedirs(BRAND, exist_ok=True)
with open(f'{BRAND}/wordmark.svg', 'w') as f:
    f.write('\n'.join(svg) + '\n')

geom = {'x': round(BX, 3), 'y': round(BY, 3), 'w': round(BW, 3), 'h': round(BH, 3), 'cap': round(CAP, 3), 'baseline': round(BASE, 3),
        'stem': round(STEM, 3) if STEM else None, 'stems': {k: round(v, 3) for k, v in fam_w.items()},
        'stemWidthsMeasured': [[n, round(w, 3)] for (n, _, _), w in zip(stem_pairs, widths)],
        'letters': [[round(L['x0'], 3), round(L['x1'], 3)] for L in letters]}
save_json(f'{WORK}/frames/wordmark_geom.json', geom)
log = {'geom': geom, 'tops': [round(t, 3) for t in tops], 'bottoms': [round(b, 3) for b in bottoms],
       'letters': [{'name': L['name'], 'contours': len(L['contours']),
                    'lines': [[{'kind': ln['kind'], 'len': round(ln['len'], 2), 'dev': round(ln['dev'], 3),
                                'c': [round(float(ln['c'][0]), 3), round(float(ln['c'][1]), 3)],
                                'deg': round(math.degrees(math.atan2(ln['d'][1], ln['d'][0])), 2)} for ln in m['lines']] for m in L['models']],
                    'joins': L['joins']} for L in letters]}
save_json(f'{WORK}/logs/05_trace.json', log)
print(json.dumps(geom, indent=1))
for L in letters:
    print(L['name'], [len(m['lines']) for m in L['models']], [[j['kind'][0] + str(j['interior']) for j in js] for js in L['joins']])
