"""F. The icons from the mark, with the project's own two scripts (this step only runs them):
  scripts/generate-icons.mjs     public/logo.svg       -> public/icons/*.png (web, true black)
  desktop/scripts/make-icon.mjs  public/brand/mark.svg -> desktop/build/icon.icns, icon.iconset/,
                                                          icon.source.json (the Mac app)
Both find their files from their own place. When the results go into another folder than the
project (MX_ARTWORK_OUT), the two scripts are copied there for the run, next to a link to the
project's node_modules (for sharp), and removed again afterwards; nothing in the project is
written. Writes logs/11_mark_icons.json."""
import os
import shutil
import subprocess

from common import LOGO, OUT, ROOT, WORK, need, save_json

SCRIPTS = (os.path.join('scripts', 'generate-icons.mjs'), os.path.join('desktop', 'scripts', 'make-icon.mjs'))
need(LOGO, 'logo (run 11_mark.py first)')
log = {'out': 'project' if os.path.samefile(OUT, ROOT) else 'elsewhere', 'runs': []}
made = []
try:
    if log['out'] == 'elsewhere':
        link = os.path.join(OUT, 'node_modules')
        if not os.path.lexists(link):
            os.symlink(os.path.join(ROOT, 'node_modules'), link)
            made.append(link)
        for rel in SCRIPTS:
            dst = os.path.join(OUT, rel)
            if os.path.exists(dst):
                raise SystemExit(f'{dst} exists already: not overwritten')
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copy2(need(os.path.join(ROOT, rel), rel), dst)
            made.append(dst)
    for rel in SCRIPTS:
        r = subprocess.run(['perl', '-e', 'alarm shift; exec @ARGV', '300', 'node', os.path.join(OUT, rel)],
                           cwd=OUT, capture_output=True, text=True)
        print(r.stdout.strip(), r.stderr.strip())
        log['runs'].append({'script': rel, 'code': r.returncode, 'stdout': r.stdout[-2000:], 'stderr': r.stderr[-2000:]})
        if r.returncode:
            raise SystemExit(f'{rel} failed')
finally:
    for path in reversed(made):
        if os.path.islink(path) or os.path.isfile(path):
            os.remove(path)
    for rel in ('scripts', os.path.join('desktop', 'scripts')):
        d = os.path.join(OUT, rel)
        if log['out'] == 'elsewhere' and os.path.isdir(d) and not os.listdir(d):
            os.rmdir(d)
save_json(f'{WORK}/logs/11_mark_icons.json', log)
