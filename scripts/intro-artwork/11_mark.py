"""F. The mark: the moment in the opening video where the light forms the galaxy that becomes
the name (20.57 s and 20.70 s): a bright core, a horizontal light streak through it and a thin
ellipse around it, white light with a red glow low in the picture. Seen as an eye: the ellipse
is the eye, the core its pupil; the pupil (and the streak, which an anamorphic lens always draws
through its light source) follows the pointer through the app's existing gaze code.

One source of truth for three outputs:
  public/brand/mark.svg    the mark, transparent background (ids prefixed mx-)
  public/logo.svg          the same, in the form the app expects: viewBox 180 120 775 520 (the
                           old logo's, so .brand-logo's aspect-ratio and every <use> keep fitting),
                           #globe = the core, #globe_cage = the streak (logoGaze.js moves both)
  src/stories/gevLogo.js   GEV_LOGO_SYMBOL: the same drawing as <symbol id="gevLogo"> (ids mxs-)

Round 2 (design critic): the video's hierarchy, core and streak dominate and the orbit is light.
The ring is a variable-width white band (11 units at the far top, 22 at the near bottom, like an
orbit in perspective) over a blurred white underlay that keeps its top closed at 16 px; red only
in the low floor glow; the streak is white-hot and soft (5 units high, white over the middle
60 %, 10 % beyond the ring) with one blurred red copy as its fringe; the core (solid r 38 inside a
blurred r 50, a light of about r 46, not a ball) with a halo of r 150 is the largest and brightest mass; the arms are particles only (4 -> 1.5 units, opacity
0.9 -> 0.35) that end inside the ring. The mark fills 64 % of the Mac tile's width.

Round 3 (design critic, round 2): the red is the loading page's red, not maroon and dusty rose:
the floor glow is #ff2a10 at 0.95 -> #d81c0c at 0.5 (offset 0.55) -> 0, and the core's halo falls
from white through cream and orange to red (#ffffff 0.95, #ffd9a0 0.5 at 0.3, #ff6a2a 0.16 at 0.65,
#ff2a10 0) instead of through pink; one stop added, gold #ffaa58 at 0.3 (offset 0.45), so the halo
passes cream, gold, orange instead of peach. The ring keeps its widths (11 units at the top, 22 at
the bottom; the critic's optional v2, 8 / 16, and a middle 10 / 18 both let the 16-px ring top dip
to 55 in Chrome, target 90; 11 / 22 holds 105), the crisp streak is 1.8 times higher (9.4 units), and the particles vary from 1 to 6 units and cluster at the
two ends of the inner ellipse, where the arms start (video, 20.57 s), instead of running as an
even dotted line.
Wherever white lies over the red glow it now falls off through cream and gold, never through
pink (white at partial alpha over red): the ring warms towards its near side (#ffffff ->
#fff6ec -> #ffdfb4) with a thin gold rim on its lower half and a soft underlay that turns gold
there; a gold under-streak under the white one; the core's soft glow is warm white #fff2de; the
particles inside the glow or the core's halo are tinted towards #ffbf80, and the streak's ends
fade through cream and gold.

Round 4 (design critic, round 3): the particle knots are many fine near-white points, as in the
video at 20.57 s, instead of a few peach beads: about three times as many dots (300 instead of
100), radius 0.8 to 3 units (was 1 to 6), all #fff7ee, densest at the knot and thinning along the
arm (sparser, smaller and fainter outwards). Dots are grouped by opacity to keep the files small.
Nothing else in the mark changed.
"""
import math
import os

import numpy as np

from common import BRAND, LOGO, STORIES_LOGO

VB = (180, 120, 775, 520)
CX, CY = 567.5, 380.0
RX, RY = 335.0, 150.0          # the orbit (2.2 : 1; the video's is 3.6 : 1, an eye is ~2 : 1); 64 % of the Mac tile
TOP_W, BOT_W, SIDE_W = 11.0, 22.0, 15.0   # ring width: thin far side (top), thick near side (bottom)
STREAK_HALF = RX * 1.1         # the streak reaches 10 % beyond the ring
CORE_R, HALO_R = 46.0, 150.0


def f(v):
    return f'{v:.2f}'.rstrip('0').rstrip('.')


def ellipse_path(cx, cy, rx, ry):
    """An ellipse as two arcs (for an even-odd ring)."""
    return (f'M{f(cx - rx)} {f(cy)}A{f(rx)} {f(ry)} 0 1 0 {f(cx + rx)} {f(cy)}'
            f'A{f(rx)} {f(ry)} 0 1 0 {f(cx - rx)} {f(cy)}Z')


# the ring: outer ellipse minus an inner ellipse shifted up, like an orbit seen in perspective
IN_RY = RY - (TOP_W + BOT_W) / 2
IN_CY = CY + (TOP_W - BOT_W) / 2
IN_RX = RX - SIDE_W
RING = ellipse_path(CX, CY, RX, RY) + ellipse_path(CX, IN_CY, IN_RX, IN_RY)


def streak_path(half_len=STREAK_HALF, half_thick=2.6):
    """A long, thin lens: 5.2 units high at the core, tapering to a point at both ends."""
    x0, x1 = CX - half_len, CX + half_len
    t = half_thick
    return (f'M{f(x0)} {f(CY)}C{f(CX - half_len * 0.5)} {f(CY - t * 0.35)} {f(CX - 60)} {f(CY - t)} {f(CX)} {f(CY - t)}'
            f'C{f(CX + 60)} {f(CY - t)} {f(CX + half_len * 0.5)} {f(CY - t * 0.35)} {f(x1)} {f(CY)}'
            f'C{f(CX + half_len * 0.5)} {f(CY + t * 0.35)} {f(CX + 60)} {f(CY + t)} {f(CX)} {f(CY + t)}'
            f'C{f(CX - 60)} {f(CY + t)} {f(CX - half_len * 0.5)} {f(CY + t * 0.35)} {f(x0)} {f(CY)}Z')


RING_WARM = '#ffdfb4'              # the ring's near (bottom) side, over the red glow
UNDER_WARM = '#ffa050'             # its soft underlay there


DOT_FILL = '#fff7ee'               # round 4: the particles are fine near-white points
DOT_OPACITIES = (0.95, 0.85, 0.75, 0.65, 0.55, 0.45)   # grouped, so each dot needs no attribute of its own


def arm_particles(phase, seed, r0=92.0, r1=0.86 * RX, turns=0.5):
    """One spiral arm of particles, as in the video at 20.57 s: a knot of many fine points at
    the end of the inner ellipse where the arm starts (angle `phase`, radius r0, on the streak's
    line), curved along that ellipse like a crescent, then the arm winding outwards (towards
    smaller angles: the right knot sits just above the line and its arm runs over the top, the
    left one just below and runs under the bottom) and thinning out to just inside the ring.

    Round 4 (critic, round 3): about three times as many dots as round 3 (150 per arm instead
    of 50), radius 0.8 to 3 units instead of up to 6, all near-white #fff7ee; the knot is the
    densest and brightest part, and along the arm the dots get sparser (positions drawn with a
    density falling along the arm), smaller and fainter. Returns {opacity: [circle, ...]}."""
    rng = np.random.default_rng(seed)
    squash = RY / RX
    out = {o: [] for o in DOT_OPACITIES}

    def put(x, y, rad, op):
        # keep every particle inside the inner edge of the ring
        if ((x - CX) / (IN_RX - 14)) ** 2 + ((y - IN_CY) / (IN_RY - 10)) ** 2 > 1:
            return
        o = min(DOT_OPACITIES, key=lambda v: abs(v - op))
        out[o].append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{rad:.2f}"/>')

    # the knot: 50 fine points along the inner ellipse's end, +-15 degrees around the arm's start
    for _ in range(50):
        a = phase + math.radians(rng.normal(0, 13))
        r = r0 + rng.normal(0, 4.5)
        rad = math.exp(rng.uniform(math.log(1.0), math.log(3.0)))
        put(CX + r * math.cos(a) + rng.normal(0, 2), CY + r * math.sin(a) * squash * 1.25 + rng.normal(0, 2),
            rad, rng.uniform(0.8, 1.0))
    # the arm: 100 points along a logarithmic spiral; their positions are drawn with a density
    # that falls along the arm (u = U^1.8), so the arm thins out; scatter grows outwards
    b = math.log(r1 / r0) / (turns * 2 * math.pi)
    for u in np.sort(0.03 + 0.97 * rng.random(100) ** 1.8):
        th = u * turns * 2 * math.pi
        r = r0 * math.exp(b * th)
        a = phase - th
        rad = math.exp(rng.uniform(math.log(0.8), math.log(2.6 - 1.2 * u)))
        op = 0.92 - 0.5 * u + rng.uniform(-0.06, 0.06)
        put(CX + r * math.cos(a) + rng.normal(0, 4 + 8 * u), CY + r * math.sin(a) * squash + rng.normal(0, 2.5 + 4.5 * u),
            rad, op)
    return out


def dots_markup():
    arms = [arm_particles(math.radians(-15), 7), arm_particles(math.radians(165), 8)]
    groups = []
    for o in DOT_OPACITIES:
        circles = ''.join(c for arm in arms for c in arm[o])
        if circles:
            groups.append(f'<g opacity="{o}">{circles}</g>')
    return ''.join(groups)


DOTS = dots_markup()
STREAK = streak_path()                       # the soft copy and the red fringe
STREAK_MAIN = streak_path(half_thick=2.6 * 1.8)   # the crisp white streak: 9.4 units high at the core


def drawing(p, gaze_ids=False):
    """The mark's elements; p = id prefix. Back to front: red floor glow, white ring underlay,
    particle arms, ring, streak (#globe_cage), core (#globe)."""
    core_id = ' id="globe"' if gaze_ids else ''
    cage_id = ' id="globe_cage"' if gaze_ids else ''
    return f'''<defs>
    <radialGradient id="{p}-low">
      <stop offset="0" stop-color="#ff2a10" stop-opacity="0.95"/>
      <stop offset="0.55" stop-color="#d81c0c" stop-opacity="0.5"/>
      <stop offset="1" stop-color="#d81c0c" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="{p}-ring" x1="0" y1="{f(CY - RY)}" x2="0" y2="{f(CY + RY)}" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#ffffff"/>
      <stop offset="0.55" stop-color="#fff6ec"/>
      <stop offset="1" stop-color="{RING_WARM}"/>
    </linearGradient>
    <linearGradient id="{p}-under-col" x1="0" y1="{f(CY - RY - 20)}" x2="0" y2="{f(CY + RY + 20)}" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#ffffff"/>
      <stop offset="0.5" stop-color="#fff0dc"/>
      <stop offset="0.78" stop-color="#ffc080"/>
      <stop offset="1" stop-color="{UNDER_WARM}"/>
    </linearGradient>
    <linearGradient id="{p}-streak" x1="{f(CX - STREAK_HALF)}" y1="0" x2="{f(CX + STREAK_HALF)}" y2="0" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#ffa050" stop-opacity="0"/>
      <stop offset="0.1" stop-color="#ffd49a" stop-opacity="0.6"/>
      <stop offset="0.2" stop-color="#ffffff"/>
      <stop offset="0.8" stop-color="#ffffff"/>
      <stop offset="0.9" stop-color="#ffd49a" stop-opacity="0.6"/>
      <stop offset="1" stop-color="#ffa050" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="{p}-understreak" x1="{f(CX - STREAK_HALF)}" y1="0" x2="{f(CX + STREAK_HALF)}" y2="0" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#ffa050" stop-opacity="0"/>
      <stop offset="0.15" stop-color="#ffb060" stop-opacity="0.85"/>
      <stop offset="0.85" stop-color="#ffb060" stop-opacity="0.85"/>
      <stop offset="1" stop-color="#ffa050" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="{p}-rim" x1="0" y1="{f(CY - RY)}" x2="0" y2="{f(CY + RY)}" gradientUnits="userSpaceOnUse">
      <stop offset="0.35" stop-color="#ffa850" stop-opacity="0"/>
      <stop offset="0.6" stop-color="#ffa850" stop-opacity="0.65"/>
      <stop offset="1" stop-color="#ff9a40" stop-opacity="0.8"/>
    </linearGradient>
    <radialGradient id="{p}-halo" cx="{f(CX)}" cy="{f(CY)}" r="{f(HALO_R)}" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.95"/>
      <stop offset="0.3" stop-color="#ffd9a0" stop-opacity="0.5"/>
      <stop offset="0.45" stop-color="#ffaa58" stop-opacity="0.3"/>
      <stop offset="0.65" stop-color="#ff6a2a" stop-opacity="0.16"/>
      <stop offset="1" stop-color="#ff2a10" stop-opacity="0"/>
    </radialGradient>
    <filter id="{p}-under" x="-20%" y="-40%" width="140%" height="180%" color-interpolation-filters="sRGB">
      <feGaussianBlur stdDeviation="9"/>
    </filter>
    <filter id="{p}-fringe" x="-10%" y="-400%" width="120%" height="900%" color-interpolation-filters="sRGB">
      <feGaussianBlur stdDeviation="5"/>
    </filter>
    <filter id="{p}-soft" x="-10%" y="-400%" width="120%" height="900%" color-interpolation-filters="sRGB">
      <feGaussianBlur stdDeviation="2.2"/>
    </filter>
    <filter id="{p}-glow" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB">
      <feGaussianBlur stdDeviation="8"/>
    </filter>
  </defs>
  <ellipse cx="{f(CX)}" cy="{f(CY + 62)}" rx="{f(RX * 1.1)}" ry="{f(RY * 0.92)}" fill="url(#{p}-low)"/>
  <ellipse cx="{f(CX)}" cy="{f(CY)}" rx="{f(RX - 4)}" ry="{f(RY - 4)}" fill="none" stroke="url(#{p}-under-col)" stroke-opacity="0.5" stroke-width="28" filter="url(#{p}-under)"/>
  <g fill="{DOT_FILL}">{DOTS}</g>
  <path d="{RING}" fill="none" stroke="url(#{p}-rim)" stroke-width="3"/>
  <path d="{RING}" fill="url(#{p}-ring)" fill-rule="evenodd"/>
  <g{cage_id}>
    <path d="{STREAK}" fill="#ff3a14" opacity="0.5" transform="translate({f(CX)} {f(CY)}) scale(1 2.2) translate({f(-CX)} {f(-CY)})" filter="url(#{p}-fringe)"/>
    <path d="{STREAK}" fill="url(#{p}-streak)" opacity="0.85" filter="url(#{p}-soft)"/>
    <path d="{STREAK_MAIN}" fill="url(#{p}-understreak)" transform="translate({f(CX)} {f(CY)}) scale(1 1.7) translate({f(-CX)} {f(-CY)})"/>
    <path d="{STREAK_MAIN}" fill="url(#{p}-streak)"/>
  </g>
  <g{core_id}>
    <circle cx="{f(CX)}" cy="{f(CY)}" r="{f(HALO_R)}" fill="url(#{p}-halo)"/>
    <circle cx="{f(CX)}" cy="{f(CY)}" r="{f(CORE_R + 4)}" fill="#fff2de" opacity="0.9" filter="url(#{p}-glow)"/>
    <circle cx="{f(CX)}" cy="{f(CY)}" r="{f(CORE_R - 8)}" fill="#ffffff"/>
  </g>'''


vb = ' '.join(f(v) for v in VB)
os.makedirs(BRAND, exist_ok=True)
mark = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vb}" role="img" aria-labelledby="mx-mark-title">
  <title id="mx-mark-title">Mixantir</title>
  <!-- The light that forms the name in the opening video: core, streak, ellipse; white light, red glow low. -->
  {drawing('mx-mark')}
</svg>
'''
with open(f'{BRAND}/mark.svg', 'w') as fh:
    fh.write(mark)

logo = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vb}" role="img" aria-labelledby="logo-title">
  <title id="logo-title">Mixantir</title>
  <!-- Same drawing as brand/mark.svg. logoGaze.js moves #globe (the core) and #globe_cage (the streak through it). -->
  {drawing('mx-logo', gaze_ids=True)}
</svg>
'''
with open(LOGO, 'w') as fh:
    fh.write(logo)

# the symbol for the stories pages: one line, no newlines inside the string
sym_body = ' '.join(line.strip() for line in drawing('mxs').splitlines())
symbol = f'<symbol id="gevLogo" viewBox="{vb}">{sym_body}</symbol>'
js = ('/** Mixantir mark (the light that forms the name in the opening video) as an SVG symbol,\n'
      ' * referenced as `<use href="#gevLogo">`. Same drawing as public/logo.svg. */\n'
      'export const GEV_LOGO_SYMBOL =\n'
      f"  '{symbol}';\n")
os.makedirs(os.path.dirname(STORIES_LOGO), exist_ok=True)
with open(STORIES_LOGO, 'w') as fh:
    fh.write(js)
print(len(mark), len(logo), len(js))
