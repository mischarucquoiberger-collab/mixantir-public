// The row of text buttons under his line (History, Voice) takes no press
// until the orb has risen past it (SPEC 27.4.2: the thing one presses is
// always the orb; the hands breaker's point 2).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('the actions row takes presses only once settled, TALK_MOVE_MS after the talk opened', () => {
  const css = read('../../ui/styles/jarvis.css');
  assert.match(
    css,
    /\.jarvis-talk-actions:not\(\[data-settled='true'\]\) \{\s*pointer-events: none;\s*\}/,
  );
  const dock = read('../../ui/views/panels/JarvisDock.vue');
  const mount = read('./mount.js');
  const ms = (source) => Number(source.match(/TALK_MOVE_MS = (\d+)/)?.[1]);
  assert.equal(ms(dock), ms(mount), 'the same move as the mount');
  assert.match(dock, /:data-settled="settled \? 'true' : 'false'"/);
  assert.match(
    dock,
    /if \(!open\) settled\.value = false;/,
    'closing: at once not',
  );
});
