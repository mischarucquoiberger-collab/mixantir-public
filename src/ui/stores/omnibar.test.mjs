// The window events between Jarvis's conversation and the app have one home
// (JARVIS_EVENTS in omnibar.js). A name typed again as text elsewhere would
// break without a sound on a rename, so this test reads the app's own files
// as text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JARVIS_EVENTS } from './omnibar.js';
import { LISTEN_EVENTS } from '../../jarvis/snapshot/shell/conversation.js';

const SRC = fileURLToPath(new URL('../..', import.meta.url));
const HOME = 'ui/stores/omnibar.js';
// Every name either side sends: his listener's table and the app's own.
const NAMES = [
  ...new Set([
    ...Object.values(LISTEN_EVENTS),
    ...Object.values(JARVIS_EVENTS),
  ]),
];

test("the heard event is his own name; the app's three are its own", () => {
  assert.equal(JARVIS_EVENTS.heard, LISTEN_EVENTS.heard);
  assert.deepEqual(
    { ...JARVIS_EVENTS },
    {
      heard: 'mixantir:jarvis-heard',
      ask: 'mixantir:jarvis-ask',
      rowRan: 'mixantir:jarvis-row-ran',
      talkAction: 'mixantir:jarvis-talk-action',
    },
  );
  assert.ok(Object.isFrozen(JARVIS_EVENTS));
  const own = [
    JARVIS_EVENTS.ask,
    JARVIS_EVENTS.rowRan,
    JARVIS_EVENTS.talkAction,
  ];
  for (const name of own)
    assert.equal(
      Object.values(LISTEN_EVENTS).includes(name),
      false,
      `${name} is not one of his`,
    );
});

/** The app's own runtime files: his snapshot, the tests and the tooling left out. */
function appFiles(dir = SRC) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(SRC, full).split(path.sep).join('/');
    if (entry.isDirectory()) {
      if (['jarvis/snapshot', 'tooling', 'testSupport'].includes(rel)) continue;
      out.push(...appFiles(full));
    } else if (
      /\.(?:m?js|vue)$/.test(entry.name) &&
      !entry.name.endsWith('.test.mjs')
    ) {
      out.push(rel);
    }
  }
  return out;
}

test('no file of the app but the home types an event name as text', () => {
  const files = appFiles();
  assert.ok(
    files.includes(HOME) && files.length > 100,
    'the walk found the app',
  );
  const copies = [];
  for (const rel of files) {
    const text = readFileSync(path.join(SRC, rel), 'utf8');
    for (const name of NAMES) {
      // A quoted name is a typed copy; a name in a comment is only words.
      const typed = ["'", '"', '`'].reduce(
        (n, q) => n + text.split(q + name + q).length - 1,
        0,
      );
      if (
        typed !==
        (rel === HOME && Object.values(JARVIS_EVENTS).includes(name) ? 1 : 0)
      )
        copies.push(`${rel}: ${name} ×${typed}`);
    }
  }
  assert.deepEqual(copies, []);
});

test('the files that send or hear these events take them from the home', () => {
  const users = {
    'ui/views/panels/Omnibar.vue': [
      'JARVIS_EVENTS.heard',
      'JARVIS_EVENTS.rowRan',
    ],
    'ui/views/panels/ChatPanel.vue': ['JARVIS_EVENTS.ask'],
    'ui/entityContextBridge.js': ['JARVIS_EVENTS.ask'],
    'ui/views/panels/JarvisDock.vue': ['JARVIS_EVENTS.talkAction'],
    'jarvis/talk/mount.js': [
      'JARVIS_EVENTS.ask',
      'JARVIS_EVENTS.rowRan',
      'JARVIS_EVENTS.talkAction',
      'LISTEN_EVENTS.holdStart',
    ],
  };
  for (const [rel, uses] of Object.entries(users)) {
    const text = readFileSync(path.join(SRC, rel), 'utf8');
    assert.match(
      text,
      /import \{[^}]*\bJARVIS_EVENTS\b[^}]*\} from '[./]*(?:ui\/)?stores\/omnibar\.js'/,
      `${rel} imports the home`,
    );
    for (const use of uses) assert.ok(text.includes(use), `${rel}: ${use}`);
  }
});
