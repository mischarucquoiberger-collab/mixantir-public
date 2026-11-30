"""A. The two media files where the page and the Mac app expect them: public/intro/media/intro.mp4
and loading.mp3 (git ignores them). When the inputs are other files (a new video or song, or a
run that writes into a scratch folder), they are copied byte for byte and checked by sha256; the
originals are never changed or moved. When an input already is that file, nothing is copied.
Writes logs/01_media.json."""
import hashlib
import os
import shutil

from common import MEDIA, SONG, VIDEO, WORK, media_duration, need, save_json


def sha(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            h.update(block)
    return h.hexdigest()


os.makedirs(MEDIA, exist_ok=True)
log = {}
for src, name in ((VIDEO, 'intro.mp4'), (SONG, 'loading.mp3')):
    need(src, name)
    dst = os.path.join(MEDIA, name)
    copied = False
    if not (os.path.exists(dst) and os.path.samefile(src, dst)):
        shutil.copy2(src, dst)
        copied = True
    s1, s2 = sha(src), sha(dst)
    if s1 != s2:
        raise SystemExit(f'sha256 differs after the copy: {name}')
    log[name] = {'sha256': s1, 'bytes': os.path.getsize(dst), 'copied': copied, 'duration': media_duration(dst)}
    print(f"sha256 equal  {s1}  {log[name]['bytes']} bytes  {name}  {'copied' if copied else 'in place'}  {log[name]['duration']} s")
save_json(f'{WORK}/logs/01_media.json', log)
