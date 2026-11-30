"""D. The look table: src/intro/data/look.json (then formatted by the project's prettier).

Two ways of writing it (look_table.py has the rules and tests/test_look_table.py their tests):
- refresh, the default when a table exists: the table is where the look's numbers live (tuned
  by hand after this step was last run in full, and the song has a block of its own), so only
  what is MEASURED here is renewed: the frame, the lettering's box, cap line, baseline, letter
  columns, viewBox and paths, the takeover time and frame, the video's and the song's lengths
  and the video's fade, and the box, origin and tile of every layer the artwork makes (they
  follow from the textures). Every other key and number stays as it is. A layer moved by hand
  is put back to its measured box by a refresh: move it here (or in 07_textures.py) instead.
- defaults (run_all.sh --defaults, or MX_ARTWORK_LOOK=defaults; also when there is no table):
  the artwork's full defaults below, for a new video. Keys this step never writes (the song
  block and its notes) are carried over from an existing table.
The lettering's paths (wordmark.viewBox and wordmark.paths, read from public/brand/wordmark.svg)
are part of this step: the page draws the lettering inline from them.

Everything the code lane needs to draw the loading page's light, as data. The semantics are
written into the file itself ("notes"); scripts/intro-artwork/preview.html is the reference implementation.
Numbers tuned against the headless-Chrome previews (10_previews.py) and the critic's targets
(12_measure.py, 15_finale_check.py).

Round 3 (critic, round 2): the veil-in is additive light (plus-lighter, rim white -> cream ->
orange -> red -> 0), so it can never darken what is under it; the veil switches to normal blend
at the hold, when it is uniformly white. The envelope is frozen at the finale's start and rises
to 1 with the ramp, so no layer breathes darker during the gesture. The veil-out fades faster
at its tail ((1 - x)^2) and warms (#ffffff -> #ffe6cf by 30 % of the fade). Deeper pulses on the light next
to the name (heat 0.5, wings 0.45, bloom 0.35); the plate dims earlier (1 until p 0.06, 0.5 at
p 0.25); the early streak wings are longer (scale 0.24 at p 0.2, 0.34 at p 0.4).

Round 4 (critic, round 3): the veil-out's tint target is lighter (#fff1e4 instead of #ffe6cf), so
the last of the veil over the dark app stays warm without turning greige over the blue globe. The
palette also lists the flare's and the veil-in rim's red and orange (hotRed, orange) and the tint.
The notes open with two or three sentences for every field that is not a plain opacity or scale
list (origin, mask.stops, drift.syncWith, finale.rampMs and per-layer rampMs, finale.envelope,
finale.veilIn, the hold with veilOut.blend, finale.veilOut, finale.veilOut.tint,
wordmark.fadeInMs, finale.bloomScale), so the code lane does not need preview.html to learn them.
No key of the look was renamed; the old mask, wordmark and finale notes keep their keys and now
point to the new entries (finale: a timeline).
"""
import json
import os

import numpy as np

import look_table
from common import BRAND, DATA, FW, FH, LOOK, LOOK_MODE, SONG, VIDEO, WORK, media_duration, prettier_write, save_json

geom = json.load(open(f'{WORK}/frames/wordmark_geom.json'))
view_box, wm_paths = look_table.wordmark_data(open(f'{BRAND}/wordmark.svg', encoding='utf-8').read())
plate = json.load(open(f'{WORK}/logs/03_plate.json'))
tb = json.load(open(f'{WORK}/frames/texture_boxes.json'))
CX = round(geom['x'] + geom['w'] / 2, 2)
CY = round(geom['y'] + geom['h'] / 2, 2)


def r(v, n=2):
    return round(float(v), n)


def box(name):
    return [r(v) for v in tb[name]['box']]


def falloff(t0, n=9):
    """Mask alpha along the ellipse radius t (0 centre, 1 rim): 1 - smoothstep(t0, 1, t), as
    n + 2 stops so the CSS gradient (linear between stops) follows the smooth curve."""
    ts = [0.0] + list(np.linspace(t0, 1.0, n + 1))
    out = []
    for t in ts:
        u = min(max((t - t0) / (1 - t0), 0), 1)
        out.append([r(t, 3), r(1 - u * u * (3 - 2 * u), 3)])
    return out


GAS_A_SCALE = [[0, 0.95], [1, 1.02]]
GAS_A_DRIFT = {'periodSec': 70, 'direction': 1}
STREAK_OPACITY = [[0, 0], [0.04, 0.45], [0.2, 0.55], [0.4, 0.65], [0.6, 0.75], [0.8, 0.85], [0.9, 0.95], [1, 1]]
STREAK_SCALE = [[0, 0.05], [0.2, 0.24], [0.4, 0.34], [0.6, 0.42], [0.8, 0.5], [0.9, 0.62], [1, 0.72]]
STREAK_SCALEY = [[0, 1], [0.8, 1], [1, 1.15]]
VEIL_TINT = '#fff1e4'   # round 4: lighter than round 3's #ffe6cf (warm, not greige over the app)

layers = [
    {'id': 'plate', 'src': 'plate.png', 'box': [0, 0, FW, FH], 'blend': 'normal',
     'opacity': [[0, 1], [0.06, 1], [0.25, 0.5], [1, 0.4]]},
    {'id': 'ember', 'src': 'ember.webp', 'box': box('ember'), 'blend': 'plus-lighter',
     'opacity': [[0, 0], [0.2, 0.22], [0.4, 0.38], [0.6, 0.49], [0.8, 0.55], [0.9, 0.57], [1, 0.6]],
     'scale': [[0, 0.86], [1, 1]], 'pulse': 0.12},
    {'id': 'gas-b', 'src': 'gas-b.webp', 'box': box('gas-b'),
     'mask': {'shape': 'ellipse', 'rx': 690, 'ry': 250, 'stops': falloff(0.3)},
     'drift': {'periodSec': 113, 'direction': -1}, 'blend': 'plus-lighter',
     'opacity': [[0, 0], [0.25, 0], [0.4, 0.16], [0.6, 0.3], [0.8, 0.4], [0.9, 0.43], [1, 0.46]],
     'scale': [[0, 0.96], [1, 1.02]], 'pulse': 0.22},
    {'id': 'gas-a', 'src': 'gas-a.webp', 'box': box('gas-a'),
     'mask': {'shape': 'ellipse', 'rx': 690, 'ry': 300, 'stops': falloff(0.3)},
     'drift': dict(GAS_A_DRIFT), 'blend': 'plus-lighter',
     'opacity': [[0, 0], [0.1, 0], [0.2, 0.14], [0.4, 0.3], [0.6, 0.42], [0.8, 0.5], [0.9, 0.52], [1, 0.56]],
     'scale': GAS_A_SCALE, 'pulse': 0.2},
    {'id': 'heat', 'src': 'heat.webp', 'box': box('heat'),
     'mask': {'shape': 'ellipse', 'rx': 430, 'ry': 150, 'stops': falloff(0.45)},
     'drift': dict(GAS_A_DRIFT, syncWith='gas-a'), 'blend': 'plus-lighter',
     'opacity': [[0, 0], [0.45, 0], [0.6, 0.18], [0.8, 0.5], [0.9, 0.78], [1, 1]],
     'scale': GAS_A_SCALE, 'pulse': 0.5},
    {'id': 'streak-core', 'src': 'streak-core.webp', 'box': box('streak-core'), 'blend': 'plus-lighter',
     'opacity': [[0, 0], [0.04, 0.8], [0.2, 0.6], [0.5, 0.5], [1, 0.6]], 'pulse': 0.2},
    {'id': 'streak-l', 'src': 'streak-l.webp', 'box': box('streak-l'), 'origin': [r(v) for v in tb['streak-l']['origin']],
     'blend': 'plus-lighter', 'opacity': STREAK_OPACITY, 'scale': STREAK_SCALE, 'scaleY': STREAK_SCALEY, 'pulse': 0.45},
    {'id': 'streak-r', 'src': 'streak-r.webp', 'box': box('streak-r'), 'origin': [r(v) for v in tb['streak-r']['origin']],
     'blend': 'plus-lighter', 'opacity': STREAK_OPACITY, 'scale': STREAK_SCALE, 'scaleY': STREAK_SCALEY, 'pulse': 0.45},
    {'id': 'bloom', 'src': 'bloom.webp', 'box': box('bloom'), 'blend': 'plus-lighter',
     'opacity': [[0, 0], [0.1, 0.06], [0.2, 0.14], [0.4, 0.23], [0.6, 0.32], [0.8, 0.42], [0.9, 0.52], [1, 0.6]],
     'scale': [[0, 1], [1, 1]], 'pulse': 0.35},
    {'id': 'wordmark', 'src': '../brand/wordmark.svg', 'box': [geom['x'], geom['y'], geom['w'], geom['h']],
     'blend': 'normal', 'color': '#ffffff', 'inline': True, 'fadeInMs': 700,
     'opacity': [[0, 1], [1, 1]]},
    {'id': 'flare', 'src': 'flare.webp', 'box': box('flare'), 'blend': 'plus-lighter',
     'opacity': [[0, 0], [1, 0]], 'scale': [[0, 1], [1, 1]]},
    {'id': 'grain', 'src': 'grain.png', 'tile': [256, 256], 'blend': 'soft-light',
     'opacity': [[0, 0], [0.05, 0.12], [1, 0.14]]},
    {'id': 'veil', 'src': None, 'color': '#ffffff', 'box': [0, 0, FW, FH], 'blend': 'normal',
     'opacity': [[0, 0], [1, 0]]},
]

look = {
    'frame': {'w': FW, 'h': FH},
    'wordmark': {'x': geom['x'], 'y': geom['y'], 'w': geom['w'], 'h': geom['h'],
                 'src': '../brand/wordmark.svg', 'cap': geom['cap'], 'baseline': geom['baseline'],
                 'letters': geom['letters'], 'viewBox': view_box, 'paths': wm_paths},
    'takeoverAt': plate['takeoverAt'],
    'takeoverFrame': plate['takeoverFrame'],
    'video': {'src': 'media/intro.mp4', 'duration': media_duration(VIDEO), 'poster': 'poster.webp',
              'fadeStartsAt': round(plate['fadeStartsFrame'] / 30, 4)},
    'audio': {'src': 'media/loading.mp3', 'duration': media_duration(SONG), 'gain': 0.6, 'envelope': 'envelope.json'},
    'layers': layers,
    'finale': {
        'rampMs': 600,
        'layers': {
            'flare': {'opacity': 1, 'scale': 2.4, 'rampMs': 900},
            'bloom': {'opacity': 0.3, 'scale': 1.0},
            'ember': {'scaleMul': 1.1},
            'gas-b': {'scaleMul': 1.06},
            'gas-a': {'scaleMul': 1.06},
            'heat': {'scaleMul': 1.06},
            'streak-l': {'scaleMul': 1.35},
            'streak-r': {'scaleMul': 1.35},
        },
        'bloomScale': 1.0,
        'veilDelayMs': 600, 'veilInMs': 500, 'holdMs': 150, 'veilOutMs': 1100,
        'envelope': 'freeze',
        'veilIn': {'shape': 'ellipse', 'centre': [CX, CY], 'aspect': 1.8, 'softness': 0.5, 'blend': 'plus-lighter',
                   'rim': [[0, '#ffffff', 1], [0.35, '#ffe2b0', 0.95], [0.6, '#ff7a2e', 0.7], [0.85, '#e0260e', 0.3], [1, '#e0260e', 0]]},
        'veilOut': {'shape': 'circle', 'centre': [CX, CY], 'softness': 0.6, 'blend': 'normal',
                    'opacityEase': 'outSquare', 'tint': [[0, '#ffffff'], [0.3, VEIL_TINT], [1, VEIL_TINT]]},
        'audioFadeOutMs': 2000,
    },
    'palette': {'black': '#000000', 'white': '#ffffff', 'whiteHot': '#fff2e2', 'cream': '#f4cc8a',
                'gold': '#e88a34', 'ember': '#d93d12', 'red': '#b31408', 'deepRed': '#5c0603',
                'hotRed': '#e0260e', 'orange': '#ff7a2e', 'veilTint': VEIL_TINT},
    'notes': {
        # round 4: for the code lane, two or three sentences per field that is not a plain key-point list
        'readFirst': "The entries from origin to finale.bloomScale say, for every field that is not a plain opacity or scale key-point list, what a program must do with it; together with coordinates, keys, pulse, drift and blend further down they are the whole contract, and nothing here needs scripts/intro-artwork/preview.html (the artwork's reference compositor, useful only as a cross-check). t is in ms since the finale started unless a note says seconds, and window px are the page's CSS px. Frame px map to window px as X = ox + x * s, Y = oy + y * s, with s = max(W / 1276, H / 720), ox = (W - 1276 * s) / 2 and oy = (H - 720 * s) / 2 for a W x H window.",
        'origin': "Layers streak-l and streak-r: origin [x, y] is the point, in frame px like box (not relative to it), about which the layer's scale and scaleY act, so each wing grows outwards from its end of the name. In CSS set transform-origin: (x - box[0])px (y - box[1])px on the layer element. A layer without origin scales about the centre of its box.",
        'mask.stops': "Layers gas-a, gas-b and heat: mask is a static alpha mask on the layer element, an ellipse centred on the box with radii rx and ry in frame px; each stop [t, a] is the alpha a at the fraction t of the way from the centre to the edge of that ellipse, linear between stops, and the last stop (alpha 0 at t = 1) holds outside it. In CSS: mask-image and -webkit-mask-image: radial-gradient(ellipse <rx>px <ry>px at 50% 50%, rgba(0,0,0,a) <t * 100>%, ...) with every stop in order. The mask belongs to the element: it scales with the element's transform but does not move with the drifting texture.",
        'drift.syncWith': "heat has drift.syncWith = gas-a: it is the hottest part of the same gas, so it must use exactly gas-a's clock, box, periodSec, direction and scale (key points and finale scaleMul), which gives both the same background-position-x on every frame (formula under drift). Compute that offset once per frame and set it on both elements in the same frame; only heat's mask, opacity and pulse differ. If the two ever slip apart, hot spots appear where there is no gas.",
        'finale.rampMs': "The finale starts once p has reached 1 (when the app is ready); with u = easeIn(min(t / finale.rampMs, 1)), easeIn(x) = x * x and rampMs 600, every layer named in finale.layers moves from its p = 1 value: opacity and scale (when given) as v1 + (target - v1) * u, and scaleMul multiplies the p = 1 scale by 1 + (scaleMul - 1) * u (for a layer with scaleY only its horizontal scale; its vertical scale stays scaleY at p = 1). A layer with its own rampMs uses u = easeIn(min(t / layer.rampMs, 1)) instead: only the flare, which goes from opacity 0 and scale 1 to opacity 1 and scale 2.4 over 900 ms; every other ramp ends at 600 ms, where the veil-in starts, so that from then on only light is added. Layers not named keep their p = 1 values, and pulse still multiplies every opacity, with env as under finale.envelope.",
        'finale.envelope': "freeze: from the finale's first frame env stops following the song and becomes env = env0 + (1 - env0) * u, where env0 is the env of the finale's first frame (the value the page used on its last loading frame) and u is the finale ramp (600 ms, see finale.rampMs); so env reaches 1 at 600 ms and stays 1. Use this env in every pulse for the whole finale, so no layer breathes darker while the light grows.",
        'finale.veilIn': "From veilDelayMs (600) for veilInMs (500), with x = (t - veilDelayMs) / veilInMs, draw the veil over the whole window with mix-blend-mode veilIn.blend = plus-lighter, placed right above the loading picture (light layers and grain) inside the same isolated stacking context, e.g. as the next sibling of the loading group, with no isolation of its own: then it can only add light, never darken. Its background is radial-gradient(ellipse <aspect * R>px <R>px at <cx>px <cy>px, #ffffff 0%, then each rim stop [s, colour, alpha] as rgba(colour, alpha) at <(f0 + s * (1 - f0)) * 100>%), where cx, cy is veilIn.centre in window px, D is the largest sqrt(((X - cx) / aspect)^2 + (Y - cy)^2) over the four window corners X, Y, R = max(easeIn(x) * (1 + softness) * D, 0.001) and f0 = max(0, 1 - softness * D / R). So the light arrives over black as red, then orange and cream, and at x = 1 the white part reaches past every corner: the window is pure white.",
        'finale.holdMs': "The veil's switch to normal blend at the hold: from veilDelayMs + veilInMs (1100) the window is uniformly #ffffff; keep it so for holdMs (150). At the end of the hold set the veil to mix-blend-mode veilOut.blend = normal with the plain colour of the first tint key (#ffffff), hide or remove the loading layers and show the app underneath, all in the same frame: nothing changes on screen, because the veil is opaque white everywhere at that moment. Keep the same veil element (or swap in an identical white one in that same frame), so nothing flickers.",
        'finale.veilOut': "From the end of the hold for veilOutMs (1100), with x = progress, the veil is a normal-blend layer of one colour (veilOut.tint) with opacity (1 - x)^2 (opacityEase outSquare: fast at first, a short tail) and a soft circular hole that opens at veilOut.centre. Mask it with mask-image: radial-gradient(circle at <cx>px <cy>px, transparent <max(0, R - softness * D)>px, #000 <max(R, 0.001)>px), where cx, cy is veilOut.centre in window px, D is the distance from it to the farthest window corner, R = easeOut(x) * (1 + softness) * D and easeOut(x) = 1 - (1 - x)^2. The app thus appears from where the name was; remove the veil at x = 1.",
        'finale.veilOut.tint': "Key points [[x, colour], ...] over the veil-out progress x: the veil's colour is interpolated linearly per channel in sRGB between the two neighbouring keys and held after the last one, so it is white at x = 0 and warms to #fff1e4 by x = 0.3, then stays there. That keeps what is left of the light warm over the dark app instead of a grey fog.",
        'wordmark.fadeInMs': "The wordmark layer is wordmark.svg drawn inline (its markup in the page with fill = color #ffffff, not an <img>: Chrome stretches a rasterised <img> SVG and moves the far letters by up to 0.3 px), in normal blend above every light layer except the flare. Its opacity rises linearly from 0 to 1 over fadeInMs (700) ms, starting at the takeover (the frame in which the plate replaces the video), and from then on its opacity list (always 1) applies. It is not in finale.layers: it stays crisp until the flare and the veil cover it.",
        'finale.bloomScale': "The bloom's scale in the finale, kept from the brief's schema: 1.0, the same value as finale.layers.bloom.scale (the bloom does not grow; the swell is the flare's). Read either; they always agree.",
        'coordinates': 'All boxes are [x, y, w, h] in pixels of the 1276x720 video frame. The page scales the frame to cover the window (scale = max(W/1276, H/720), centred), exactly like the video with object-fit: cover, so the lettering stays where the video put it. Boxes may reach beyond the frame.',
        'keys': 'opacity, scale and scaleY are piecewise-linear key points [[p, value], ...] over the loading progress p (0..1), clamped outside. scale is uniform about the transform origin; scaleY, when present, replaces the vertical scale (the streak wings grow in length, not in thickness). The transform origin is the box centre, or origin [x, y] in frame px when given (the streak wings grow outwards from the ends of the name).',
        'pulse': 'effective opacity = opacity(p) * (1 - pulse + pulse * env), env = envelope.json value / 255 at the song time (env 1 on a beat). Use the envelope frame round(t * fps). The light breathes only while the song can be heard (playing, gain above zero, not muted; SPEC 11.1 point 7): with no song (missing file, refused autoplay, muted, silenced, a hidden page) env = 1, the breathing rests. prefers-reduced-motion: env = 1 and no drift. In the finale (finale.envelope = freeze) env stops following the song: env = env0 + (1 - env0) * u, env0 = env at the moment the finale starts, u the finale ramp below, so no layer breathes darker during the gesture.',
        'drift': 'gas layers repeat in x with tile width = box w (the textures tile seamlessly) and move direction * w px per periodSec s (background-position-x = direction * w * (t / periodSec mod 1), t = seconds since the loading page appeared). heat has syncWith gas-a: it MUST use the same t, box, period, direction and scale as gas-a, because it is the same gas (its hottest part); only its mask differs.',
        'mask': 'See mask.stops at the top: a static elliptical alpha mask on the layer element, centred on the box, rx and ry in frame px.',
        'blend': 'plus-lighter adds the sRGB values and clamps; layers stack in this order inside one isolated group over the opaque black page (the finale\'s veil-in adds onto the same group, see finale). grain uses soft-light (neutral grey 128 does nothing, black stays black) as a CSS-pixel tile over the whole window: plus-lighter would lift the true black.',
        'plate': 'The plate is opaque (normal blend) over the black page; from p = 0.06 it dims (0.5 at p = 0.25, 0.4 at p = 1), so the video\'s grey halo steps back and the warm bloom takes over the light next to the letters; the crisp wordmark (opacity 1) keeps the letters white.',
        'wordmark': 'See wordmark.fadeInMs at the top: drawn inline in white, normal blend, fades in over fadeInMs right after the takeover, then stays at opacity 1.',
        'takeover': 'Show the plate (and hide the video) at the first presented video frame whose mediaTime >= takeoverAt (requestVideoFrameCallback). Frames 714..716 match the plate within the video\'s own frame-to-frame change; the fade to black starts at video.fadeStartsAt.',
        'p0': 'At p = 0 every light layer is at opacity 0 and the plate at 1, so the page equals the plate alone (checked in headless Chrome: 0 pixels differ while the wordmark has not faded in).',
        'veil': 'The veil is plain white over the whole window (the frame covers the window, so its box does too); in the finale it is shaped by a radial mask (see finale).',
        'finale': "One gesture: the name returns into the point of light it was born from, the light fills the screen from there, and opens from there onto the app. Timeline, t in ms from the moment p reaches 1: 0 to 600 the layer ramps with env frozen (finale.rampMs, finale.envelope); 0 to 900 the flare grows from the name's centre and swallows the word; 600 to 1100 the additive veil-in (finale.veilIn); 1100 to 1250 the hold at full white, where the veil switches to normal blend and the app goes underneath (finale.holdMs); 1250 to 2350 the veil-out with its hole and tint (finale.veilOut, finale.veilOut.tint). When the song is heard, every time from 0 to full white (1100) is multiplied by one factor between 0.75 and 1.3 so that full white falls on the beat (song.beat); the hold and the veil-out keep theirs. The song fades out from t = 0 under the revealed app over clamp(10 s - the time it has been audible, 2.2 s, 8 s), most of the drop in the first half (SPEC 11.1 point 4; audioFadeOutMs is not used by the page), and from 600 ms until the veil-out nothing in the picture gets darker.",
    },
}

os.makedirs(DATA, exist_ok=True)
old = look_table.loads(open(LOOK, encoding='utf-8').read()) if os.path.exists(LOOK) else None
if LOOK_MODE not in ('refresh', 'defaults'):
    raise SystemExit(f'MX_ARTWORK_LOOK must be refresh or defaults, not {LOOK_MODE!r}')
if old is None or LOOK_MODE == 'defaults':
    table, kept = look_table.defaults(old, look)
    report = {'mode': 'defaults', 'hadTable': old is not None, 'kept': kept}
    print(f"look table: the artwork's defaults{'' if old is None else ' (an existing table was replaced)'}; kept from the old table: {kept or 'nothing'}")
else:
    table, changes, notes = look_table.refresh(old, look)
    report = {'mode': 'refresh', 'changes': changes, 'notes': notes}
    print(f'look table: refreshed what is measured; {len(changes)} value(s) changed, everything else kept')
    for c in changes:
        print(f"  {c['path']}: {json.dumps(c['old'])[:120]} -> {json.dumps(c['new'])[:120]}")
    for n in notes:
        print('  note:', n)
with open(LOOK, 'w', encoding='utf-8') as f:
    f.write(look_table.dumps(table))
print(prettier_write(LOOK))
save_json(f'{WORK}/logs/08_look.json', report)
