// The sound popup opens inside #title-bar (foundation.css). The left panel
// stack shares z-index 100 and comes later in the page, so it would cover
// the popup's lower switches; the title bar is lifted only while it is open.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('the open sound popup lifts the title bar just above the left panels, and only while open', () => {
  const css = readFileSync(
    new URL('../../styles/foundation.css', import.meta.url),
    'utf8',
  );
  const bar = css.indexOf('#title-bar {');
  assert.match(css.slice(bar), /^#title-bar \{[^}]*z-index: 100;/);
  const lift = css.indexOf('#title-bar:has(#sound-control.is-open) {');
  assert.ok(lift > bar, 'the lift sits right after the #title-bar rule');
  assert.ok(lift < css.indexOf('#title-bar .title-glow {'));
  assert.match(css.slice(lift), /^#title-bar:has\(#sound-control\.is-open\) \{\s*z-index: 101;\s*\}/);
  assert.equal(
    css.match(/(^|\n)#title-bar(:has\([^)]*\))? \{[^}]*z-index/g).length,
    2,
    'the title bar itself has no other z-index',
  );
});
