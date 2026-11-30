"""Tiny SVG path helpers (M, L, C, Z absolute) for checks and debug overlays."""
import re

import numpy as np


def parse(d):
    toks = re.findall(r'[MLCZ]|-?\d*\.?\d+(?:e-?\d+)?', d)
    polys, cur, cmd, nums = [], [], None, []

    def flush():
        nonlocal nums
        if cmd == 'M' and len(nums) >= 2:
            if cur:
                polys.append(np.array(cur))
            cur.clear()
            cur.append((nums[0], nums[1]))
        elif cmd == 'L':
            for k in range(0, len(nums), 2):
                cur.append((nums[k], nums[k + 1]))
        elif cmd == 'C':
            for k in range(0, len(nums), 6):
                p0 = np.array(cur[-1])
                p1, p2, p3 = np.array(nums[k:k + 2]), np.array(nums[k + 2:k + 4]), np.array(nums[k + 4:k + 6])
                for t in np.linspace(0, 1, 24)[1:]:
                    q = (1 - t) ** 3 * p0 + 3 * (1 - t) ** 2 * t * p1 + 3 * (1 - t) * t * t * p2 + t ** 3 * p3
                    cur.append(tuple(q))
        nums = []

    for t in toks:
        if t in 'MLCZ':
            flush()
            if t == 'Z':
                if cur:
                    polys.append(np.array(cur))
                cur = []
            cmd = t
        else:
            nums.append(float(t))
    flush()
    if cur:
        polys.append(np.array(cur))
    return polys


def svg_paths(svg_text):
    return re.findall(r'<path[^>]*\sd="([^"]+)"', svg_text)


def viewbox(svg_text):
    m = re.search(r'viewBox="([^"]+)"', svg_text)
    return [float(v) for v in m.group(1).split()]
