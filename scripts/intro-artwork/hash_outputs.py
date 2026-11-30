"""The files this generator delivers, their sha256, and a comparison of two result folders.

usage: python3 hash_outputs.py [<results folder>]             sha256 list (default: the project)
       python3 hash_outputs.py --compare <results> <project>  byte comparison, file by file;
                                                              look.json is compared as data
The comparison is how a run that wrote into a scratch folder is checked against the project:
every picture, the lettering, the mark, the logo, the icons and envelope.json must be
byte-identical; the look table must hold the same data (its tuned numbers live there, and a
refresh keeps them), and the formatting is reported separately."""
import glob
import hashlib
import json
import os
import sys

# Relative paths (with / on every system) of the delivered files; a trailing * is a pattern.
RESULTS = (
    'public/intro/media/intro.mp4', 'public/intro/media/loading.mp3',
    'public/intro/poster.webp', 'public/intro/plate.png',
    'public/intro/ember.webp', 'public/intro/gas-a.webp', 'public/intro/gas-b.webp', 'public/intro/heat.webp',
    'public/intro/streak-core.webp', 'public/intro/streak-l.webp', 'public/intro/streak-r.webp',
    'public/intro/bloom.webp', 'public/intro/flare.webp', 'public/intro/grain.png',
    'public/brand/wordmark.svg', 'public/brand/mark.svg', 'public/logo.svg', 'src/stories/gevLogo.js',
    'public/icons/*.png',
    'desktop/build/icon.icns', 'desktop/build/icon.iconset/*.png', 'desktop/build/icon.source.json',
    'src/intro/data/envelope.json', 'src/intro/data/look.json',
)
LOOK_REL = 'src/intro/data/look.json'


def result_files(root):
    """{relative path: absolute path} of the delivered files under root (patterns expanded)."""
    out = {}
    for rel in RESULTS:
        if '*' in rel:
            for p in sorted(glob.glob(os.path.join(root, *rel.split('/')))):
                out[os.path.relpath(p, root).replace(os.sep, '/')] = p
        else:
            out[rel] = os.path.join(root, *rel.split('/'))
    return out


def sha(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            h.update(block)
    return h.hexdigest()


def compare(results, project):
    a, b = result_files(results), result_files(project)
    rows = []
    for rel in sorted(set(a) | set(b)):
        pa, pb = a.get(rel), b.get(rel)
        if not (pa and os.path.exists(pa)):
            rows.append((rel, 'missing in the results'))
        elif not (pb and os.path.exists(pb)):
            rows.append((rel, 'missing in the project'))
        elif sha(pa) == sha(pb):
            rows.append((rel, 'byte-identical'))
        elif rel == LOOK_REL:
            same = json.load(open(pa, encoding='utf-8')) == json.load(open(pb, encoding='utf-8'))
            rows.append((rel, 'same data, other formatting' if same else 'DATA DIFFERS'))
        else:
            rows.append((rel, 'DIFFERS'))
    return rows


if __name__ == '__main__':
    here = os.path.dirname(os.path.abspath(__file__))
    root = os.path.dirname(os.path.dirname(here))
    if sys.argv[1:2] == ['--compare']:
        rows = compare(os.path.abspath(sys.argv[2]), os.path.abspath(sys.argv[3] if len(sys.argv) > 3 else root))
        for rel, state in rows:
            print(f'{state:28s} {rel}')
        bad = [r for r in rows if r[1] not in ('byte-identical',)]
        print(f'# {len(rows) - len(bad)} of {len(rows)} byte-identical' + (f'; {len(bad)} other: ' + ', '.join(r[0] for r in bad) if bad else ''))
        sys.exit(1 if any(r[1] in ('DIFFERS', 'DATA DIFFERS') or r[1].startswith('missing') for r in rows) else 0)
    target = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else root
    for rel, p in result_files(target).items():
        print(f'{sha(p) if os.path.exists(p) else "-" * 64}  {rel}')
