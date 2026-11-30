"""C. Check the traced wordmark against the video, rendered by headless Chrome.

Renders public/brand/wordmark.svg white on black at its place in the 1276x720
frame, as an <img> moved by a CSS transform (what the page will do), at device
scale 1 and 3. Compares with the plate:
  - letter core: pixels at least half covered by the crisp letter, i.e. above the
    local midpoint between halo and core (the same definition the trace used);
  - plain half brightness (> 127.5), the definition in the brief, for reference.
Reports IoU and the edge distance both ways (sub-pixel contours, frame px), and
writes preview/trace-overlay-3x.png (red: video core only, green: vector only,
yellow: both), trace-overlay-3x-left/right.png (the vector outline in green over
the plate at 3x) and preview/trace.png (the three stacked).
"""
import json

import cv2
import numpy as np
from PIL import Image
from scipy.spatial import cKDTree
from skimage import measure

from common import HERE, WORK, FH, FW, render, save_json

geom = json.load(open(f'{WORK}/frames/wordmark_geom.json'))
# Two ways the page may draw it: inline <svg> (the file's markup injected, as logoGaze.js does
# with the logo) and <img>. Chrome rasterises an <img> SVG at a whole-pixel size and then
# stretches it to the fractional box, which moves the far letters by up to ~0.3 px; inline SVG
# is drawn as paths with the exact transform. The check uses ?mode=inline|img.
page = f'''<!doctype html><html><head><meta charset="utf-8"><style>
html,body{{margin:0;background:#000;overflow:hidden}}
.f{{position:relative;width:{FW}px;height:{FH}px;background:#000;overflow:hidden;color:#fff}}
.w{{position:absolute;left:0;top:0;width:{geom["w"]}px;height:{geom["h"]}px;
transform:translate({geom["x"]}px,{geom["y"]}px);transform-origin:0 0;display:block}}
img.w{{filter:brightness(0) invert(1)}}
</style></head><body><div class="f" id="f"></div>
<script>
const mode=new URLSearchParams(location.search).get('mode')||'inline';
const f=document.getElementById('f');
if(mode==='img'){{const i=new Image();i.className='w';i.src='/tree/brand/wordmark.svg';f.appendChild(i);i.decode().then(()=>{{window.__ready=true}});}}
else{{fetch('/tree/brand/wordmark.svg').then(r=>r.text()).then(t=>{{f.innerHTML=t;const s=f.querySelector('svg');s.setAttribute('class','w');s.removeAttribute('width');s.removeAttribute('height');requestAnimationFrame(()=>{{window.__ready=true}});}});}}
</script></body></html>'''
with open(f'{WORK}/tmp/trace-check.html', 'w') as f:
    f.write(page)
jobs = {'shots': [{'url': f'/work/tmp/trace-check.html?mode={m}', 'w': FW, 'h': FH, 'dpr': d,
                   'out': f'{WORK}/tmp/trace-render-{m}-{d}x.png', 'waitFor': 'window.__ready===true'}
                  for d in (1, 3) for m in ('inline', 'img')]}
code, stdout, stderr = render(jobs, 'trace', 180)
print(stdout[-600:], stderr[-600:])

plate = np.load(f'{WORK}/frames/plate_f32.npy').astype(np.float64)
# the same local threshold as the trace
exec(open(f'{HERE}/05_trace.py').read().split('# ---------------------------------------------------------------- level map')[1]
     .split('crop = plate[')[0])
Tfull = np.clip((halo_map(plate) + 255.0) / 2.0, 185, 235)  # noqa: F821 (defined by the exec above)
X0, Y0, X1, Y1 = 360, 320, 912, 404      # letter region
out = {}
for mode, d in (('img', 1), ('img', 3), ('inline', 1), ('inline', 3)):
    ren = np.asarray(Image.open(f'{WORK}/tmp/trace-render-{mode}-{d}x.png').convert('L')).astype(np.float64)
    if d == 1:
        p, t = plate, Tfull
    else:
        p = cv2.resize(plate, None, fx=3, fy=3, interpolation=cv2.INTER_CUBIC)
        t = cv2.resize(Tfull, None, fx=3, fy=3, interpolation=cv2.INTER_CUBIC)
    sl = (slice(Y0 * d, Y1 * d), slice(X0 * d, X1 * d))
    vec = ren[sl] >= 127.5
    core = (p - t)[sl] >= 0
    half = p[sl] > 127.5
    iou = float((vec & core).sum() / (vec | core).sum())
    iou_half = float((vec & half).sum() / (vec | half).sum())
    # edges: sub-pixel contours in frame px (pixel edges at integers)
    def cont(field, level):
        cs = measure.find_contours(field, level)
        return np.vstack([np.stack([X0 + (c[:, 1] + 0.5) / d, Y0 + (c[:, 0] + 0.5) / d], 1) for c in cs if len(c) > 8])
    cv = cont(ren[sl], 127.5)
    cc = cont((p - t)[sl], 0.0)
    d_vc = cKDTree(cc).query(cv)[0]      # vector edge -> video edge
    d_cv = cKDTree(cv).query(cc)[0]      # video edge -> vector edge
    worst = cv[np.argsort(d_vc)[-5:]]
    # Where are the points farther than 0.6 px? Near an acute vertex (interior < 70 deg: the
    # notches of M, N, A, X that the glow fills) or elsewhere?
    tl = json.load(open(f'{WORK}/logs/05_trace.json'))
    acute = np.array([j['at'] for L in tl['letters'] for js in L['joins'] for j in js
                      if j['kind'] == 'sharp' and j['interior'] < 70])
    def where(points, dist):
        far = points[dist > 0.6]
        if not len(far):
            return {'nearAcuteVertex': 0, 'elsewhere': 0, 'elsewhereMax': 0}
        near = cKDTree(acute).query(far)[0] < 3.5
        rest = dist[dist > 0.6][~near]
        return {'nearAcuteVertex': int(near.sum()), 'elsewhere': int((~near).sum()),
                'elsewhereMax': round(float(rest.max()), 3) if len(rest) else 0,
                'elsewhereAt': [[round(float(a), 1), round(float(b), 1)] for a, b in far[~near][:6]]}
    out[f'{mode}-{d}x'] = {'iouCore': round(iou, 4), 'iouHalfBrightness': round(iou_half, 4),
                    'vectorToVideo': {'mean': round(float(d_vc.mean()), 3), 'p99': round(float(np.percentile(d_vc, 99)), 3),
                                      'max': round(float(d_vc.max()), 3), 'over0.6': int((d_vc > 0.6).sum()), 'points': len(d_vc)},
                    'videoToVector': {'mean': round(float(d_cv.mean()), 3), 'p99': round(float(np.percentile(d_cv, 99)), 3),
                                      'max': round(float(d_cv.max()), 3), 'over0.6': int((d_cv > 0.6).sum()), 'points': len(d_cv)},
                    'worstVectorPoints': [[round(float(a), 2), round(float(b), 2)] for a, b in worst],
                    'farVectorPoints': where(cv, d_vc), 'farVideoPoints': where(cc, d_cv)}
    if d == 3 and mode == 'inline':
        rgb = np.zeros(vec.shape + (3,), np.uint8)
        rgb[core & ~vec] = (255, 40, 30)
        rgb[vec & ~core] = (40, 255, 60)
        rgb[vec & core] = (255, 230, 70)
        Image.fromarray(rgb).save(f'{WORK}/preview/trace-overlay-3x.png')
        # 3x crop with the video underneath and the vector outline
        base = np.clip(p[sl], 0, 255).astype(np.uint8)
        base = np.stack([base] * 3, -1)
        edge = cv2.Canny((vec * 255).astype(np.uint8), 50, 150) > 0
        base[edge] = (60, 255, 80)
        Image.fromarray(base[:, : base.shape[1] // 2]).save(f'{WORK}/preview/trace-overlay-3x-left.png')
        Image.fromarray(base[:, base.shape[1] // 2:]).save(f'{WORK}/preview/trace-overlay-3x-right.png')
        half = base.shape[1] // 2
        sheet = np.full((rgb.shape[0] * 3 + 24, rgb.shape[1], 3), 24, np.uint8)
        sheet[:rgb.shape[0]] = rgb
        sheet[rgb.shape[0] + 12:2 * rgb.shape[0] + 12, :half] = base[:, :half]
        sheet[2 * rgb.shape[0] + 24:, :base.shape[1] - half] = base[:, half:]
        Image.fromarray(sheet).save(f'{WORK}/preview/trace.png')
save_json(f'{WORK}/logs/06_trace_check.json', out)
print(json.dumps(out, indent=1))
