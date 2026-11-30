"""The generator folder runs from any checkout: no path of one machine, no name of a job's
working folders, the product's name only where a person reads it, and every result written
under the project's own folders (through common.py).

Run: PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts/intro-artwork/tests"""
import os
import re
import unittest

FOLDER = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROJECT = os.path.dirname(os.path.dirname(FOLDER))
TEXT = ('.py', '.sh', '.mjs', '.html', '.md', '.json')

# Absolute paths of one machine, and the names of the working folders the scripts came from.
MACHINE = re.compile(r'/Users/|/private/tmp|/var/folders|/opt/homebrew|/home/[a-z]|claude-501|scratchpad')
JOB = re.compile(r'\boutput/|assets-work|trees/[a-z]\b|artwork-scripts|blank-run')


def product_name():
    """The product's name as a person reads it: the page's title (index.html). Read from there,
    so that this test does not carry the name itself."""
    with open(os.path.join(PROJECT, 'index.html'), encoding='utf-8') as f:
        found = re.search(r'<title>\s*([^<]+?)\s*</title>', f.read())
    return found.group(1) if found else ''


# The name is written with capitals where a person reads it; in lower case it is part of an
# identifier, a key, a path or an address.
NAME = product_name()
NAME_IN_CODE = re.compile(re.escape(NAME.lower())) if NAME and NAME != NAME.lower() else None


def lines(path):
    with open(path, encoding='utf-8') as f:
        return f.read().splitlines()


def files():
    for d, dirs, names in os.walk(FOLDER):
        dirs[:] = [x for x in dirs if x not in ('__pycache__',)]
        for n in names:
            if n.endswith(TEXT):
                yield os.path.join(d, n)


class FolderRules(unittest.TestCase):
    def test_no_machine_paths_no_job_folders_no_name_in_code(self):
        self.assertIsNotNone(NAME_IN_CODE, 'the product name is read from the title of index.html')
        found = []
        for path in files():
            if os.path.basename(path) == os.path.basename(__file__):
                continue
            for i, line in enumerate(lines(path), 1):
                for rule in (MACHINE, JOB, NAME_IN_CODE):
                    m = rule.search(line)
                    if m:
                        found.append(f'{os.path.relpath(path, FOLDER)}:{i}: {m.group(0)}')
        self.assertEqual(found, [])

    def test_results_go_through_common(self):
        """Steps write into the result folders only through common.py's paths, never by a
        literal project path of their own."""
        literal = re.compile(r"""['"](?:public|src|desktop)/""")
        found = []
        for path in files():
            name = os.path.basename(path)
            if not name.endswith('.py') or name in ('common.py', 'hash_outputs.py', os.path.basename(__file__)) or '/tests/' in path:
                continue
            for i, line in enumerate(lines(path), 1):
                code = line.split('#', 1)[0]
                if literal.search(code):
                    found.append(f'{name}:{i}: {line.strip()[:100]}')
        self.assertEqual(found, [])


if __name__ == '__main__':
    unittest.main()
