"""The look table (src/intro/data/look.json) as 08_look.py writes it: pure functions, no files.

The look table is where the look's numbers live: the artwork's defaults were tuned by hand
afterwards, and other parts of the project add blocks of their own (the song's). So the
generator has two ways of writing it:

- refresh (the default when a table exists): only what is MEASURED from the video and the
  artwork is renewed, every other key and number is kept exactly as found. Measured are the
  frame, the lettering's box, cap line, baseline, letter columns, viewBox and paths, the
  takeover time and frame, the video's and the song's lengths and the video's fade, and for
  every layer the box, origin and tile that follow from its texture.
- defaults (an explicit switch, for a new video, or when no table exists): the artwork's full
  defaults for every key the artwork writes; keys it never writes (the song block and the notes
  that belong to it) are carried over from an existing table.

Numbers keep the text they were written with (1.0 stays 1.0, 1e-7 stays 1e-7), so a refresh
that measures the same values writes the same file.
"""
import copy
import json
import re

# Top-level keys the artwork step writes. Anything else in a table belongs to someone else.
OWNED = ('frame', 'wordmark', 'takeoverAt', 'takeoverFrame', 'video', 'audio', 'layers', 'finale',
         'palette', 'notes')
MEASURED_TOP = ('frame', 'takeoverAt', 'takeoverFrame')
MEASURED_IN = {
    'wordmark': ('x', 'y', 'w', 'h', 'cap', 'baseline', 'letters', 'viewBox', 'paths'),
    'video': ('duration', 'fadeStartsAt'),
    'audio': ('duration',),
}
MEASURED_LAYER = ('box', 'origin', 'tile')


class RawFloat(float):
    """A float that remembers how it was written."""

    def __new__(cls, text):
        value = super().__new__(cls, text)
        value.raw = text
        return value


def loads(text):
    return json.loads(text, parse_float=RawFloat)


def _number(v):
    if isinstance(v, RawFloat):
        return v.raw
    return json.dumps(v)


def dumps(obj, indent=2):
    """Like json.dumps(obj, indent=2), but numbers keep their written form; ends with a newline."""
    def enc(v, level):
        pad = ' ' * (indent * (level + 1))
        end = ' ' * (indent * level)
        if isinstance(v, dict):
            if not v:
                return '{}'
            items = [f'{pad}{json.dumps(str(k), ensure_ascii=False)}: {enc(x, level + 1)}' for k, x in v.items()]
            return '{\n' + ',\n'.join(items) + '\n' + end + '}'
        if isinstance(v, (list, tuple)):
            if not v:
                return '[]'
            return '[\n' + ',\n'.join(pad + enc(x, level + 1) for x in v) + '\n' + end + ']'
        if isinstance(v, bool) or v is None:
            return json.dumps(v)
        if isinstance(v, (int, float)):
            return _number(v)
        if isinstance(v, str):
            return json.dumps(v, ensure_ascii=False)
        raise TypeError(f'not JSON: {type(v).__name__}')
    return enc(obj, 0) + '\n'


def same(a, b):
    """Deep equality of JSON values; 1 and 1.0 are the same number."""
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(same(a[k], b[k]) for k in a)
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(same(x, y) for x, y in zip(a, b))
    if isinstance(a, bool) or isinstance(b, bool):
        return a is b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return a == b
    return a == b


def wordmark_data(svg_text):
    """viewBox ("x y w h") and the paths [{letter, rule, d}] of wordmark.svg, in reading order."""
    vb = re.search(r'viewBox="([^"]+)"', svg_text)
    if not vb:
        raise ValueError('wordmark.svg has no viewBox')
    paths = []
    for m in re.finditer(r'<path\b([^>]*)>', svg_text):
        attrs = m.group(1)
        d = re.search(r'\bd="([^"]+)"', attrs)
        if not d:
            continue
        letter = re.search(r'data-letter="([^"]+)"', attrs)
        rule = re.search(r'fill-rule="([^"]+)"', attrs)
        paths.append({'letter': letter.group(1) if letter else '', 'rule': rule.group(1) if rule else 'nonzero',
                      'd': ' '.join(d.group(1).split())})
    return vb.group(1), paths


def _put(target, key, value, path, changes):
    """Sets target[key] = value unless it is already the same; records what changed."""
    if key in target:
        if same(target[key], value):
            return
        changes.append({'path': path, 'old': target[key], 'new': value})
    else:
        changes.append({'path': path, 'old': None, 'new': value, 'added': True})
    target[key] = copy.deepcopy(value)


def refresh(table, fresh):
    """Renews only the measured parts of `table` from `fresh` (the defaults built from this
    run's measurements). Returns (new table, changes, notes); `table` is not changed."""
    out = copy.deepcopy(table)
    changes, notes = [], []
    for key in MEASURED_TOP:
        if key in fresh:
            _put(out, key, fresh[key], key, changes)
    for block, keys in MEASURED_IN.items():
        if block not in fresh:
            continue
        if not isinstance(out.get(block), dict):
            _put(out, block, fresh[block], block, changes)
            continue
        for key in keys:
            if key in fresh[block]:
                _put(out[block], key, fresh[block][key], f'{block}.{key}', changes)
    fresh_layers = {L['id']: L for L in fresh.get('layers', [])}
    if not isinstance(out.get('layers'), list):
        _put(out, 'layers', fresh.get('layers', []), 'layers', changes)
    else:
        seen = set()
        for layer in out['layers']:
            lid = layer.get('id') if isinstance(layer, dict) else None
            if lid not in fresh_layers:
                notes.append(f'layer {lid!r} is not one the artwork makes: kept as it is')
                continue
            seen.add(lid)
            for key in MEASURED_LAYER:
                if key in fresh_layers[lid]:
                    _put(layer, key, fresh_layers[lid][key], f'layers[{lid}].{key}', changes)
        for lid in fresh_layers:
            if lid not in seen:
                notes.append(f'layer {lid!r} of the artwork is not in the table: not added (a refresh never adds a layer)')
    return out, changes, notes


def defaults(table, fresh):
    """The artwork's full defaults; keys the artwork never writes are carried over from `table`
    (top-level keys outside OWNED, and notes whose keys the defaults do not have), placed
    before the notes. Returns (new table, kept keys)."""
    out = {}
    kept = []
    extra = [k for k in (table or {}) if k not in OWNED]
    for key, value in fresh.items():
        if key == 'notes':
            for k in extra:
                out[k] = copy.deepcopy(table[k])
                kept.append(k)
            extra = []
        out[key] = copy.deepcopy(value)
    for k in extra:
        out[k] = copy.deepcopy(table[k])
        kept.append(k)
    old_notes = (table or {}).get('notes')
    if isinstance(old_notes, dict) and isinstance(out.get('notes'), dict):
        for k, v in old_notes.items():
            if k not in out['notes']:
                out['notes'][k] = v
                kept.append(f'notes.{k}')
    return out, kept
