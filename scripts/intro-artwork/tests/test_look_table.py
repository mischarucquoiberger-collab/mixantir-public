"""Unit tests of look_table.py (the look table's refresh and defaults; no numpy needed).

Run: PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/intro-artwork/tests"""
import copy
import json
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.dont_write_bytecode = True
import look_table as lt  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(HERE)))
PROJECT_LOOK = os.path.join(ROOT, 'src', 'intro', 'data', 'look.json')


def read(path):
    with open(path, encoding='utf-8') as f:
        return f.read()


def fresh_table():
    """A small table as the artwork's defaults would build it."""
    return {
        'frame': {'w': 1276, 'h': 720},
        'wordmark': {'x': 383.908, 'y': 336.024, 'w': 511.287, 'h': 49.995, 'src': '../brand/wordmark.svg',
                     'cap': 336.024, 'baseline': 386.019, 'letters': [[383.909, 435.831]],
                     'viewBox': '0 0 511.287 49.995', 'paths': [{'letter': 'M', 'rule': 'evenodd', 'd': 'M0 0L1 1Z'}]},
        'takeoverAt': 23.8,
        'takeoverFrame': 714,
        'video': {'src': 'media/intro.mp4', 'duration': 24.866667, 'poster': 'poster.webp', 'fadeStartsAt': 24.1667},
        'audio': {'src': 'media/loading.mp3', 'duration': 81.607596, 'gain': 0.6, 'envelope': 'envelope.json'},
        'layers': [
            {'id': 'plate', 'src': 'plate.png', 'box': [0, 0, 1276, 720], 'opacity': [[0, 1], [1, 0.4]]},
            {'id': 'heat', 'src': 'heat.webp', 'box': [-200.45, 124.77, 1680.0, 472.5],
             'opacity': [[0, 0], [0.8, 0.5], [1, 1]], 'pulse': 0.5},
            {'id': 'streak-l', 'src': 'streak-l.webp', 'box': [-528.0, 329.02, 900.0, 64.0], 'origin': [372.0, 361.02],
             'opacity': [[0, 0], [1, 1]]},
            {'id': 'grain', 'src': 'grain.png', 'tile': [256, 256], 'opacity': [[0, 0], [1, 0.14]]},
        ],
        'finale': {'rampMs': 600, 'veilIn': {'centre': [639.55, 361.02]}},
        'palette': {'white': '#ffffff'},
        'notes': {'readFirst': 'artwork note', 'pulse': 'artwork pulse note'},
    }


def tuned_table():
    """The same table after hand tuning and after the song's builders added their block."""
    t = fresh_table()
    t['layers'][1]['opacity'] = [[0, 0], [0.8, 0.42], [0.9, 0.62], [1, 1]]   # tuned by hand
    t['layers'][1]['pulse'] = 0.55
    t['audio']['gain'] = 0.5
    t['finale']['veilIn']['centre'] = [640, 362]                              # moved by hand
    t['finale']['holdMs'] = 170
    t['notes']['pulse'] = 'corrected pulse note'
    t['song'] = {'data': 'song.json', 'strength': 1.2, 'voices': {'stretch': 0.14}}
    notes = t.pop('notes')
    notes['song.voices'] = 'song note'
    t['notes'] = notes
    t['layers'].append({'id': 'letters-light', 'box': [1, 2, 3, 4]})          # someone else's layer
    return t


class Dumps(unittest.TestCase):
    def test_same_text_as_json_dumps_for_plain_data(self):
        data = tuned_table()
        self.assertEqual(lt.dumps(data), json.dumps(data, indent=2) + '\n')

    def test_numbers_keep_their_written_form(self):
        text = '{\n  "a": 1.0,\n  "b": 1e-7,\n  "c": [\n    2240.0,\n    3,\n    -0.50\n  ],\n  "d": "x"\n}\n'
        self.assertEqual(lt.dumps(lt.loads(text)), text)

    def test_empty_containers_and_literals(self):
        self.assertEqual(lt.dumps({'a': {}, 'b': [], 'c': None, 'd': True}),
                         json.dumps({'a': {}, 'b': [], 'c': None, 'd': True}, indent=2) + '\n')


class Refresh(unittest.TestCase):
    def test_keeps_every_tuned_number_and_foreign_block(self):
        table = tuned_table()
        out, changes, _ = lt.refresh(table, fresh_table())
        self.assertEqual(changes, [])
        self.assertTrue(lt.same(out, table))
        self.assertEqual(lt.dumps(out), lt.dumps(table))

    def test_renews_what_is_measured_and_only_that(self):
        table = tuned_table()
        fresh = fresh_table()
        fresh['takeoverAt'] = 23.7667
        fresh['takeoverFrame'] = 713
        fresh['wordmark']['x'] = 384.5
        fresh['wordmark']['paths'][0]['d'] = 'M0 0L2 2Z'
        fresh['video']['duration'] = 25.0
        fresh['audio']['duration'] = 90.5
        fresh['layers'][1]['box'] = [-200.45, 148.77, 1680.0, 472.5]
        fresh['layers'][1]['opacity'] = [[0, 0], [1, 0.3]]                  # a default, not measured
        fresh['layers'][2]['origin'] = [388.0, 361.02]
        fresh['layers'][3]['tile'] = [512, 512]
        fresh['finale']['veilIn']['centre'] = [600, 300]                    # follows the name, but kept
        out, changes, _ = lt.refresh(table, fresh)
        self.assertEqual(sorted(c['path'] for c in changes), sorted([
            'takeoverAt', 'takeoverFrame', 'wordmark.x', 'wordmark.paths', 'video.duration', 'audio.duration',
            'layers[heat].box', 'layers[streak-l].origin', 'layers[grain].tile']))
        self.assertEqual(out['takeoverAt'], 23.7667)
        self.assertEqual(out['layers'][1]['box'], [-200.45, 148.77, 1680.0, 472.5])
        self.assertEqual(out['layers'][1]['opacity'], [[0, 0], [0.8, 0.42], [0.9, 0.62], [1, 1]])
        self.assertEqual(out['layers'][1]['pulse'], 0.55)
        self.assertEqual(out['audio']['gain'], 0.5)
        self.assertEqual(out['finale'], table['finale'])
        self.assertEqual(out['song'], table['song'])
        self.assertEqual(out['notes'], table['notes'])
        self.assertEqual(list(out), list(table))
        self.assertEqual(table['takeoverAt'], 23.8, 'the input table is not changed')

    def test_adds_missing_measured_keys(self):
        table = tuned_table()
        del table['wordmark']['paths']
        del table['wordmark']['viewBox']
        out, changes, _ = lt.refresh(table, fresh_table())
        self.assertEqual({c['path'] for c in changes}, {'wordmark.paths', 'wordmark.viewBox'})
        self.assertTrue(all(c.get('added') for c in changes))
        self.assertEqual(out['wordmark']['paths'], fresh_table()['wordmark']['paths'])

    def test_never_adds_or_drops_a_layer(self):
        table = tuned_table()
        table['layers'] = [L for L in table['layers'] if L['id'] != 'grain']
        out, changes, notes = lt.refresh(table, fresh_table())
        self.assertEqual([L['id'] for L in out['layers']], ['plate', 'heat', 'streak-l', 'letters-light'])
        self.assertEqual(out['layers'][3], {'id': 'letters-light', 'box': [1, 2, 3, 4]})
        self.assertTrue(any("'grain'" in n for n in notes))
        self.assertTrue(any("'letters-light'" in n for n in notes))
        self.assertEqual(changes, [])

    def test_keeps_number_text_when_value_is_unchanged(self):
        text = lt.dumps(tuned_table()).replace('"rampMs": 600', '"rampMs": 600.0')
        table = lt.loads(text)
        out, changes, _ = lt.refresh(table, fresh_table())
        self.assertEqual(changes, [])
        self.assertEqual(lt.dumps(out), text)


class Defaults(unittest.TestCase):
    def test_writes_the_artworks_defaults_and_keeps_foreign_keys(self):
        table = tuned_table()
        out, kept = lt.defaults(table, fresh_table())
        self.assertEqual(out['layers'], fresh_table()['layers'])
        self.assertEqual(out['finale'], fresh_table()['finale'])
        self.assertEqual(out['notes']['pulse'], 'artwork pulse note')
        self.assertEqual(out['song'], table['song'])
        self.assertEqual(out['notes']['song.voices'], 'song note')
        self.assertEqual(list(out)[-2:], ['song', 'notes'])
        self.assertEqual(sorted(kept), ['notes.song.voices', 'song'])

    def test_without_a_table(self):
        out, kept = lt.defaults(None, fresh_table())
        self.assertEqual(out, fresh_table())
        self.assertEqual(kept, [])


class Wordmark(unittest.TestCase):
    SVG = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10.5 5" role="img">\n'
           '  <title id="mx-wordmark-title">Name</title>\n'
           '  <path data-letter="M" fill-rule="evenodd" d="M0 0L1  1\n Z"/>\n'
           '  <path data-letter="I" d="M2 0L3 1Z"/>\n</svg>\n')

    def test_viewbox_and_paths_in_reading_order(self):
        vb, paths = lt.wordmark_data(self.SVG)
        self.assertEqual(vb, '0 0 10.5 5')
        self.assertEqual(paths, [{'letter': 'M', 'rule': 'evenodd', 'd': 'M0 0L1 1 Z'},
                                 {'letter': 'I', 'rule': 'nonzero', 'd': 'M2 0L3 1Z'}])

    def test_no_viewbox_is_an_error(self):
        with self.assertRaises(ValueError):
            lt.wordmark_data('<svg><path d="M0 0Z"/></svg>')


@unittest.skipUnless(os.path.exists(PROJECT_LOOK), 'no look table in this checkout')
class ProjectTable(unittest.TestCase):
    def test_refresh_of_the_projects_table_with_itself_changes_nothing(self):
        text = read(PROJECT_LOOK)
        table = lt.loads(text)
        out, changes, _ = lt.refresh(table, copy.deepcopy(table))
        self.assertEqual(changes, [])
        self.assertEqual(lt.dumps(out), json.dumps(json.loads(text), indent=2) + '\n')

    def test_the_projects_table_has_the_lettering_paths(self):
        table = lt.loads(read(PROJECT_LOOK))
        self.assertEqual(''.join(p['letter'] for p in table['wordmark']['paths']), 'MIXANTIR')


if __name__ == '__main__':
    unittest.main()
