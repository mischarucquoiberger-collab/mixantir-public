"""Double-check every delivered file from scratch; writes logs/99_verify.json.

Media byte equality, poster identity, plate black outside the glow, texture borders and sizes,
JSON validity and prettier, the .gitignore lines, the SVG files parse, the icon files' sizes,
the icns, the logo's gaze, and which result files this run wrote (files under the results'
folder that changed during the run but are not results are listed apart: other programs, a dev
server for example, may write there too)."""
import hashlib
import json
import os
import subprocess
import xml.etree.ElementTree as ET

import numpy as np
from PIL import Image

from common import (BRAND, ENVELOPE, ICONS, INTRO, LOGO, LOOK, MAC_BUILD, MEDIA, OUT, ROOT, SONG, STORIES_LOGO, VIDEO,
                    WORK, prettier, save_json)
from hash_outputs import RESULTS, result_files

out = {}
sha = lambda p: hashlib.sha256(open(p, 'rb').read()).hexdigest()  # noqa: E731
out['media'] = {
    'intro.mp4': {'sha256Equal': sha(VIDEO) == sha(f'{MEDIA}/intro.mp4'), 'sha256': sha(VIDEO), 'bytes': os.path.getsize(f'{MEDIA}/intro.mp4')},
    'loading.mp3': {'sha256Equal': sha(SONG) == sha(f'{MEDIA}/loading.mp3'), 'sha256': sha(SONG), 'bytes': os.path.getsize(f'{MEDIA}/loading.mp3')},
}
# git ignores the media (asked of the project: the rules are its .gitignore)
media_rel = [os.path.relpath(os.path.join(ROOT, 'public', 'intro', 'media', n), ROOT) for n in ('intro.mp4', 'loading.mp3')]
ign = subprocess.run(['git', '-C', ROOT, 'check-ignore', *media_rel], capture_output=True, text=True).stdout.split()
out['gitignored'] = ign

poster = np.asarray(Image.open(f'{INTRO}/poster.webp').convert('RGB'))
chrome0 = np.asarray(Image.open(f'{WORK}/frames/chrome/f0000.png').convert('RGB'))
out['poster'] = {'size': [poster.shape[1], poster.shape[0]], 'identicalToChromeFrame0': bool((poster == chrome0).all()),
                 'losslessWebP': open(f'{INTRO}/poster.webp', 'rb').read(16)[12:16] == b'VP8L'}

plate = np.asarray(Image.open(f'{INTRO}/plate.png').convert('RGB')).astype(int)
nz = plate.max(-1) > 0
ys, xs = np.nonzero(nz)
out['plate'] = {'size': [plate.shape[1], plate.shape[0]], 'nonzeroBox': [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())],
                'outsideBoxAllZero': bool(plate[:ys.min()].max() == 0 and plate[ys.max() + 1:].max() == 0),
                'grey': bool((plate[..., 0] == plate[..., 1]).all() and (plate[..., 1] == plate[..., 2]).all())}

tex = {}
for name in ('ember.webp', 'gas-a.webp', 'heat.webp', 'gas-b.webp', 'streak-core.webp', 'streak-l.webp', 'streak-r.webp',
             'bloom.webp', 'flare.webp', 'grain.png', 'plate.png'):
    p = f'{INTRO}/{name}'
    a = np.asarray(Image.open(p).convert('RGB')).astype(int)
    rows = int(max(a[:2].max(), a[-2:].max()))
    cols = int(max(a[:, :2].max(), a[:, -2:].max()))
    tex[name] = {'bytes': os.path.getsize(p), 'size': [a.shape[1], a.shape[0]], 'topBottomMax': rows, 'leftRightMax': cols}
    if name.endswith('.webp'):
        tex[name]['lossless'] = open(p, 'rb').read(16)[12:16] == b'VP8L'
# the ember's dim tails: mean neighbour step inside 8x8 blocks against across block borders
# (lossy WebP flattens the blocks and steps at their borders; round 2 measured 35.6, even dither ~1)
em = np.asarray(Image.open(f'{INTRO}/ember.webp').convert('RGB')).astype(float)[..., 0]
dd = np.abs(np.diff(em, axis=1))
bord = (np.arange(dd.shape[1]) % 8) == 7
dim = (em[:, :-1] >= 2) & (em[:, :-1] <= 14) & (em[:, 1:] >= 2) & (em[:, 1:] <= 14)
tex['ember.webp']['dimTailBlockStepRatio'] = round(float(dd[:, bord][dim[:, bord]].mean() / dd[:, ~bord][dim[:, ~bord]].mean()), 2)
out['textures'] = tex
out['texturesTotalBytes'] = sum(v['bytes'] for v in tex.values())
out['texturesEachUnder500KB'] = all(v['bytes'] <= 500 * 1024 for v in tex.values())

look = json.load(open(LOOK))
env = json.load(open(ENVELOPE))
srcs = [L['src'] for L in look['layers'] if L.get('src')]
out['look'] = {'valid': True, 'layers': [L['id'] for L in look['layers']],
               'allSourcesExist': all(os.path.exists(os.path.normpath(f'{INTRO}/{s}')) for s in srcs),
               'p0AllLightLayersZero': all(L['opacity'][0][1] == 0 for L in look['layers'] if L['id'] not in ('plate', 'wordmark')),
               'p0PlateOpaque': next(L for L in look['layers'] if L['id'] == 'plate')['opacity'][0][1] == 1,
               'heatLockedToGasA': (lambda a, h: a['box'] == h['box'] and a['scale'] == h['scale'] and a['drift']['periodSec'] == h['drift']['periodSec'] and a['drift']['direction'] == h['drift']['direction'] and look['finale']['layers'].get('gas-a') == look['finale']['layers'].get('heat'))(*[next(L for L in look['layers'] if L['id'] == i) for i in ('gas-a', 'heat')]),
               'noStaleFiles': sorted(n for n in os.listdir(INTRO) if n.endswith(('.webp', '.png')) and n != 'poster.webp'
                                      and n not in {L['src'] for L in look['layers'] if L.get('src')}),
               'lettering': ''.join(p['letter'] for p in look['wordmark'].get('paths', [])),
               'takeoverAt': look['takeoverAt'],
               'finaleVeilInAdditive': look['finale']['veilIn'].get('blend') == 'plus-lighter',
               'finaleVeilOutNormal': look['finale']['veilOut'].get('blend') == 'normal',
               'finaleEnvelopeFrozen': look['finale'].get('envelope') == 'freeze',
               'finaleLayerRampsEndBeforeVeil': all((v.get('rampMs', look['finale']['rampMs']) <= look['finale']['veilDelayMs']) or k == 'flare'
                                                    for k, v in look['finale']['layers'].items())}
fc = json.load(open(f'{WORK}/logs/15_finale_check.json'))
out['finaleCheck'] = {k: {'pass': fc[k]['pass'], 'worstDrop': fc[k]['worstDrop']} for k in ('static', 'live')}
# round 4: the brown haze (critic's rule, whole 1920x1080 frame, every frame 600 ms .. white)
for k in ('static', 'live'):
    out['finaleCheck'][k].update({'brownMaxPct': fc[k]['brownMaxPct'], 'brownUnder2PctEveryFrame': fc[k]['brownUnder2PctEveryFrame'],
                                  'brownAt733to900': {str(r['ms']): r['brownPct'] for r in fc[k]['colour'] if 730 <= r['ms'] <= 901},
                                  'dimWarmOutsideLensSkirtTotal': fc[k]['dimWarmOutsideLensSkirtTotal'],
                                  'dimWarmOutsideSkirtAndVeilMaxPerFrame': fc[k]['dimWarmOutsideSkirtAndVeilMaxPerFrame']})
# round 4: the code lane's notes open the notes, one entry per field that is not a plain key-point list
NOTE_KEYS = ['readFirst', 'origin', 'mask.stops', 'drift.syncWith', 'finale.rampMs', 'finale.envelope', 'finale.veilIn',
             'finale.holdMs', 'finale.veilOut', 'finale.veilOut.tint', 'wordmark.fadeInMs', 'finale.bloomScale']
out['look']['notesOpenWithFieldEntries'] = list(look['notes'].keys())[:len(NOTE_KEYS)] == NOTE_KEYS
out['look']['notesOldKeysKept'] = all(k in look['notes'] for k in ('coordinates', 'keys', 'pulse', 'drift', 'mask', 'blend', 'plate',
                                                                   'wordmark', 'takeover', 'p0', 'veil', 'finale'))
out['look']['veilOutTint'] = look['finale']['veilOut']['tint']
out['markParticles'] = json.load(open(f'{WORK}/logs/13_mark_check.json')).get('particles')
out['envelope'] = {'fps': env['fps'], 'frames': len(env['values']), 'min': min(env['values']), 'max': max(env['values']),
                   'coversSong': len(env['values']) / env['fps'] >= look['audio']['duration']}
r = prettier('--check', LOOK, ENVELOPE, STORIES_LOGO)
out['prettier'] = (r.stdout.strip() or r.stderr.strip()).splitlines()[-1]

svgs = {}
for p in (f'{BRAND}/wordmark.svg', f'{BRAND}/mark.svg', LOGO):
    root = ET.parse(p).getroot()
    ids = [e.get('id') for e in root.iter() if e.get('id')]
    svgs[os.path.relpath(p, OUT)] = {'bytes': os.path.getsize(p), 'viewBox': root.get('viewBox'), 'paths': sum(1 for e in root.iter() if e.tag.endswith('path')),
                                      'uniqueIds': len(ids) == len(set(ids)), 'hasGlobe': 'globe' in ids, 'hasGlobeCage': 'globe_cage' in ids}
out['svg'] = svgs
js = open(STORIES_LOGO).read()
out['gevLogo.js'] = {'bytes': len(js.encode()), 'exportsSymbol': 'export const GEV_LOGO_SYMBOL' in js, 'symbolId': 'id="gevLogo"' in js,
                     'viewBox': 'viewBox="180 120 775 520"' in js}

icons = {}
for f in sorted(os.listdir(ICONS)):
    im = Image.open(f'{ICONS}/{f}')
    icons[f] = {'size': list(im.size), 'bytes': os.path.getsize(f'{ICONS}/{f}')}
out['icons'] = icons
iconset = {f: list(Image.open(f'{MAC_BUILD}/icon.iconset/{f}').size) for f in sorted(os.listdir(f'{MAC_BUILD}/icon.iconset'))}
out['iconset'] = iconset
icns = open(f'{MAC_BUILD}/icon.icns', 'rb').read()
out['icns'] = {'bytes': len(icns), 'magic': icns[:4].decode(), 'lengthField': int.from_bytes(icns[4:8], 'big') == len(icns)}

out['gaze'] = json.load(open(f'{WORK}/logs/14_gaze.json')).get('followsPointer') if os.path.exists(f'{WORK}/logs/14_gaze.json') else None

# What this run wrote: every result file newer than the run's start (run_all.sh leaves the stamp
# logs/run.start), and anything else under the results' folders that changed meanwhile.
stamp = f'{WORK}/logs/run.start'
since = os.path.getmtime(stamp) if os.path.exists(stamp) else 0
results = result_files(OUT)
# the media copies keep their originals' times (shutil.copy2): 01_media.py says whether it copied them
media_log = json.load(open(f'{WORK}/logs/01_media.json')) if os.path.exists(f'{WORK}/logs/01_media.json') else {}
out['mediaCopiedThisRun'] = {k: v.get('copied') for k, v in media_log.items()}
written = {r for r, p in results.items() if os.path.exists(p) and (os.path.getmtime(p) >= since or media_log.get(os.path.basename(p), {}).get('copied'))}
out['resultsWritten'] = sorted(written)
out['resultsNotWritten'] = sorted(set(results) - written)
others = []
for top in sorted({r.split('/')[0] for r in RESULTS}):
    for d, dirs, names in os.walk(os.path.join(OUT, top)):
        dirs[:] = [x for x in dirs if x not in ('node_modules', '.git', '.vite', 'release', 'generated')]
        for n in names:
            p = os.path.join(d, n)
            rel = os.path.relpath(p, OUT)
            if rel not in results and os.path.getmtime(p) >= since and since:
                others.append(rel)
out['otherFilesChangedDuringTheRun'] = sorted(others)[:200]
save_json(f'{WORK}/logs/99_verify.json', out)
print(json.dumps(out, indent=1))
