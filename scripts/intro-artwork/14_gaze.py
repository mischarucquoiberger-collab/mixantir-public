"""F. The new logo still follows the pointer through the app's own gaze code (src/logoGaze.js):
gaze-check.html inlines public/logo.svg as the title bar does, moves the pointer and reads the
transforms of the core and the streak before and after; it also draws the stories' symbol
(src/stories/gevLogo.js). Writes preview/gaze-check.png and logs/14_gaze.json."""
import json
import os
import re

from common import OUT, ROOTS, WORK, render, save_json

roots = {'/src/stories/': os.path.join(OUT, 'src', 'stories'), **ROOTS}   # the symbol of this run first
code, out, err = render({'roots': roots, 'shots': [{
    'url': '/scripts/gaze-check.html', 'w': 800, 'h': 320, 'out': f'{WORK}/preview/gaze-check.png',
    'waitFor': 'window.__ready===true', 'eval': 'window.__check().then(r=>{window.__r=r})',
    'result': 'new Promise(ok=>{const t=setInterval(()=>{if(window.__r){clearInterval(t);ok(window.__r)}},50)})'}]}, 'gaze', 120)
print(out[-1500:], err[-800:])
m = re.search(r'result [^:]+: (\{.*\})', out)
result = json.loads(m.group(1)) if m else None
moved = bool(result and result['inlined'] and result['before'] != result['after'])
save_json(f'{WORK}/logs/14_gaze.json', {'result': result, 'followsPointer': moved})
print('gaze: the core and the streak follow the pointer' if moved else 'gaze: NOT moving (see logs/14_gaze.json)')
