"""F. Checks of the mark at small sizes and in the icons; writes logs/13_mark_check.json.

- mark.svg drawn by Chrome into 16x16 and 32x32 canvases on black (mark-preview.html exports the
  pixels): the brightness of the ring's top arc (critic: at least 90 of 255 at 16 px), the core,
  and the side of the ring.
- The Mac icon (icon_512x512@2x.png, 1024 px) and the PWA icon-512.png: how much of the tile's
  width the mark fills (columns with any pixel brighter than the tile by more than 40 levels).
- Round 3, the critic's colour targets on the same two icons: the strongest red (largest R among
  pixels with G <= 0.3 R; target R >= 190) and the most saturated pixel; no dusty-rose pixels
  (R 120..220 with G/R > 0.45 and B/R > 0.4) farther than 60 viewBox units from the core.
- Round 4, the particle knots: how many dots, their radii and colour (from mark.svg), and
  preview/mark-knots.png: the video at 20.57 s, the Mac icon (1024 px) around the core, and
  both knots at 4x (nearest neighbour).
First renders mark-preview.html (preview/mark.png and the 16 and 32 px pixels).
"""
import json
import re

import numpy as np
from PIL import Image

from common import BRAND, ICONS, MAC_BUILD, ROOTS, WORK, chrome_tone, decode_ffmpeg, render

VB = (180, 120, 775, 520)
CX, CY, RX, RY = 567.5, 380.0, 335.0, 150.0
code, txt, err = render({'roots': {**ROOTS, '/desk/': MAC_BUILD},
                          'shots': [{'url': '/scripts/mark-preview.html', 'w': 1900, 'h': 3460, 'out': f'{WORK}/preview/mark.png',
                                     'waitFor': 'window.__ready===true', 'result': 'window.__result'}]}, 'mark', 300)
with open(f'{WORK}/logs/13_mark_preview.out', 'w') as f:
    f.write(txt + err)
m = re.search(r'result [^:]+: (\{.*\})', txt)
if not m:
    raise SystemExit('mark-preview.html gave no result: ' + (txt + err)[-800:])
res = json.loads(m.group(1))
out = {}
for s in (16, 32):
    a = np.array(res['px'][str(s)], float).reshape(s, s, 4)[..., :3].max(-1)   # brightest channel
    k = s / VB[2]
    oy = (s - VB[3] * k) / 2
    cols = range(int(np.floor((CX - 0.6 * RX - VB[0]) * k)), int(np.ceil((CX + 0.6 * RX - VB[0]) * k)))
    top = []
    for c in cols:                                   # follow the ring's top arc column by column
        dx = (c + 0.5) / k + VB[0] - CX
        y = (CY - RY * np.sqrt(max(1 - (dx / RX) ** 2, 0)) + 5.5 - VB[1]) * k + oy   # middle of the 11-unit top band
        top.append(a[max(int(np.floor(y - 1.5)), 0):int(np.ceil(y + 1.5)), c].max())   # brightest pixel within 1.5 px of it
    rows = 'follows the arc'
    xs = (CX - RX - VB[0]) * k
    out[f'mark{s}'] = {'ringTopRow': rows, 'ringTopMin': int(min(top)), 'ringTopMean': round(float(np.mean(top)), 1),
                       'ringLeftSide': int(a[int((CY - VB[1]) * k + oy), int(np.floor(xs)):int(np.floor(xs)) + 2].max()),
                       'core': int(a[int((CY - VB[1]) * k + oy), int((CX - VB[0]) * k)])}

# where the logo lands in each icon: make-icon.mjs fits the 775 x 520 viewBox into a 610-px box
# centred in 1024; generate-icons.mjs into size * inset, centred (the core is the image centre)
for name, path, tile, px_per_unit in (('mac1024', f'{MAC_BUILD}/icon.iconset/icon_512x512@2x.png', (100, 924), 610 / 775),
                                      ('pwa512', f'{ICONS}/icon-512.png', (0, 512), round(512 * 0.78) / 775)):
    im = np.asarray(Image.open(path).convert('RGB')).astype(int)
    bg = im[im.shape[0] // 2 - 5:im.shape[0] // 2 + 5, tile[0] + 4:tile[0] + 10].mean((0, 1))
    lit = (np.abs(im - bg).max(-1) > 40)
    xs = np.nonzero(lit.any(0))[0]
    ring = np.nonzero((im.min(-1) > 200).any(0))[0]          # white ring / streak / core columns
    w = tile[1] - tile[0]
    out[name] = {'tileWidth': w, 'markWidthPx': int(xs.max() - xs.min() + 1), 'markFillPct': round(100 * (xs.max() - xs.min() + 1) / w, 1),
                 'whiteWidthPct': round(100 * (ring.max() - ring.min() + 1) / w, 1), 'tileColour': '#%02x%02x%02x' % tuple(int(v) for v in bg)}
    # colour targets
    R, G, B = im[..., 0].astype(float), im[..., 1].astype(float), im[..., 2].astype(float)
    hh, ww = R.shape
    yy, xx = np.mgrid[0:hh, 0:ww]
    far = np.hypot(xx - ww / 2, yy - hh / 2) > 60 * px_per_unit
    red_ok = G <= 0.3 * R
    sat = R - np.maximum(G, B)
    iy, ix = np.unravel_index(np.argmax(sat), sat.shape)
    rose = (R >= 120) & (R <= 220) & (G > 0.45 * R) & (B > 0.4 * R)
    # the rule also counts neutral grey (white light fading over the dark tile) and tan edges;
    # 'pink' is the part where blue keeps up with green, i.e. white at partial alpha over red
    grey = (np.abs(R - G) < 0.12 * R) & (np.abs(R - B) < 0.12 * R)
    pink = rose & ~grey & (B > 0.75 * G)
    out[name].update({'strongestRedR': int(R[red_ok].max()), 'mostSaturatedPixel': '#%02x%02x%02x' % tuple(int(v) for v in im[iy, ix]),
                      'dustyRosePixelsBeyond60u': int((rose & far).sum()), 'dustyRosePixelsAll': int(rose.sum()),
                      'ofWhichNeutralGreyBeyond60u': int((rose & far & grey).sum()), 'ofWhichPinkBeyond60u': int((pink & far).sum()),
                      'pxPerUnit': round(float(px_per_unit), 4)})
json.dump(out, open(f'{WORK}/logs/13_mark_check.json', 'w'), indent=1)
print(json.dumps(out, indent=1))

# --- round 4: the particle knots
svg = open(f'{BRAND}/mark.svg').read()
dots = re.search(r'<g fill="(#[0-9a-f]{6})">(.*?)</g>\s*<path', svg, re.S)
radii = [float(v) for v in re.findall(r'<circle cx="[^"]+" cy="[^"]+" r="([^"]+)"/>', dots.group(2))]
ops = re.findall(r'<g opacity="([^"]+)">', dots.group(2))
out['particles'] = {'count': len(radii), 'fill': dots.group(1), 'radiusMin': min(radii), 'radiusMax': max(radii),
                    'radiusMedian': round(float(np.median(radii)), 2), 'opacityGroups': ops}
print(json.dumps(out['particles']))
json.dump(out, open(f'{WORK}/logs/13_mark_check.json', 'w'), indent=1)

from PIL import ImageDraw, ImageFont  # noqa: E402

try:
    font = ImageFont.truetype('/System/Library/Fonts/Helvetica.ttc', 22)
except OSError:
    font = ImageFont.load_default()
video = Image.fromarray(np.clip(chrome_tone(decode_ffmpeg(617, 1)[0]) + 0.5, 0, 255).astype(np.uint8))   # 20.567 s
W_, H_ = 1200, 520
panels = [(video.crop((638 - 260, 360 - 90, 638 + 260, 360 + 90)), 'video, 20.57 s (the knots: hundreds of fine points)')]
for tag, path in (('this run', f'{MAC_BUILD}/icon.iconset/icon_512x512@2x.png'),):
    panels.append((Image.open(path).convert('RGB').crop((512 - 300, 512 - 130, 512 + 300, 512 + 130)), f'Mac icon 1024 px, {tag}'))
zooms = []
for tag, path in (('this run', f'{MAC_BUILD}/icon.iconset/icon_512x512@2x.png'),):
    im = Image.open(path).convert('RGB')
    for side, box in (('right knot', (560, 440, 680, 530)), ('left knot', (370, 500, 490, 590))):
        zooms.append((im.crop(box).resize((480, 360), Image.NEAREST), f'{tag}, {side}, x4'))
sheet = Image.new('RGB', (W_ + 16, 2 * (H_ + 34) + (360 + 34) + 60), (14, 14, 16))
d = ImageDraw.Draw(sheet)
d.text((8, 12), f"The mark's particle knots: {out['particles']['count']} fine points, r {out['particles']['radiusMin']} to {out['particles']['radiusMax']} units, {out['particles']['fill']} ", fill=(255, 255, 255), font=font)
y = 50
for im, text in panels:
    sheet.paste(im.resize((W_, round(im.height * W_ / im.width)), Image.LANCZOS), (8, y + 28))
    d.text((8, y + 2), text, fill=(230, 230, 230), font=font)
    y += round(im.height * W_ / im.width) + 34
for k, (im, text) in enumerate(zooms):
    x = 8 + (k % 2) * 600
    yy = y + (k // 2) * (360 + 34)
    sheet.paste(im, (x, yy + 28))
    d.text((x, yy + 2), text, fill=(230, 230, 230), font=font)
sheet = sheet.crop((0, 0, sheet.width, y + (360 + 34) + 8))
sheet.save(f'{WORK}/preview/mark-knots.png', optimize=True)
