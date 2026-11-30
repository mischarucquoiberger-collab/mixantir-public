"""Debug overlay: traced outlines (green) and contour (red) over the plate, x8."""
import json, sys
import cv2, numpy as np
from PIL import Image
from common import WORK, BRAND
from svgpath import parse, svg_paths
plate = np.load(f'{WORK}/frames/plate_f32.npy')
geom = json.load(open(f'{WORK}/frames/wordmark_geom.json'))
svg = open(f'{BRAND}/wordmark.svg').read()
Z = 8
x0, y0, x1, y1 = 370, 328, 900, 394
img = cv2.resize(plate[y0:y1, x0:x1], None, fx=Z, fy=Z, interpolation=cv2.INTER_NEAREST)
rgb = np.stack([img * 0.6] * 3, -1).astype(np.uint8).copy()
up, Tup = np.load(f'{WORK}/frames/trace_field.npy')
for d in svg_paths(svg):
    for poly in parse(d):
        pts = ((poly + [geom['x'], geom['y']] - [x0, y0]) * Z * 16).round().astype(np.int32)
        cv2.polylines(rgb, [pts], True, (60, 255, 60), 1, cv2.LINE_AA, shift=4)
out = f'{WORK}/tmp/trace-debug.png'
h = rgb.shape[0]
Image.fromarray(np.concatenate([rgb[:, :rgb.shape[1] // 2], rgb[:, rgb.shape[1] // 2:]], 0)).save(out)
print(out)
