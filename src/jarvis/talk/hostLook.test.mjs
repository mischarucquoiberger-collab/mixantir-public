// The host's look around his talk (src/ui/styles/jarvis.css and
// JarvisDock.vue), the lead's points 3, 4 and 8:
// - while the orb moves nothing of the talk takes a press;
// - on the fold the dock's disc and ring stay away until the orb arrives;
// - the hint keeps to the column's measure, on two lines when one is too
//   wide, and the talk grows by that line;
// - five exchange lines while the talk's orb stands clear of the top bar;
// - a soft round darkening under the talk's orb.
import '../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hintLines } from './mount.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const css = read('../../ui/styles/jarvis.css');
const dock = read('../../ui/views/panels/JarvisDock.vue');

test('while the orb moves nothing of the talk takes a press; it settles with the move', () => {
  assert.match(
    css,
    /#jarvis-talk:not\(\[data-settled='true'\]\) > \* \{\s*pointer-events: none;\s*\}/,
  );
  assert.match(
    dock,
    /<section id="jarvis-talk"[^>]*:data-settled="settled \? 'true' : 'false'"/,
  );
});

test('the fold: the disc and ring wait for the orb (320 ms), then fade in as at the landing', () => {
  const rule = css.match(
    /\.jarvis-dock\[data-folding='true'\]\s*\.jarvis-dock-button \{([^}]*)\}/,
  )?.[1];
  assert.ok(rule, 'a rule for the fold');
  for (const property of ['border-color', 'box-shadow'])
    assert.match(rule, new RegExp(`${property} 250ms linear 320ms`), property);
  assert.match(rule, /transform 320ms/);
  // The disc is a gradient, which does not fade: on the fold the button has
  // none, and its ::before draws it, fading in once the orb has arrived.
  assert.match(rule, /background: transparent;/);
  const before = css.match(
    /\.jarvis-dock\[data-folding='true'\]\s*\.jarvis-dock-button::before \{([^}]*)\}/,
  )?.[1];
  assert.match(before ?? '', /background: var\(--jarvis-dock-disc\);/);
  assert.match(
    before ?? '',
    /animation: jarvis-dock-disc-in 250ms linear 320ms both;/,
  );
  assert.match(css, /background: var\(--jarvis-dock-disc\);/);
  assert.match(
    css,
    /\.jarvis-dock\[data-folding='true'\] \.jarvis-dock-ring \{\s*transition: opacity 250ms linear 320ms;\s*\}/,
  );
  // The mark is on the element before the body's data-jarvis-talk changes.
  assert.ok(
    dock.indexOf("el.setAttribute('data-folding', 'true')") <
      dock.indexOf('watch([phase, expanded, () => store.talk]'),
  );
});

test('the hint keeps to the measure; two lines make the talk one line taller', () => {
  assert.match(
    css,
    /#jarvis-talk \.jarvis-talk__hint \{\s*max-width: var\(--measure\);\s*white-space: normal;/,
  );
  assert.match(
    css,
    /#jarvis-talk\[data-hint-lines='2'\] \{\s*--talk-hint: 2\.5rem;\s*\}/,
  );
  const hint = document.createElement('p');
  hint.textContent =
    'Places, layers, > commands. Hold the space bar or the orb to talk.';
  const rects = (tops) => () => ({
    selectNodeContents() {},
    getClientRects: () => tops.map((top) => ({ top, width: 100, height: 16 })),
  });
  const doc = hint.ownerDocument;
  const original = doc.createRange;
  try {
    doc.createRange = rects([614, 614.4]);
    assert.equal(hintLines(hint), 1);
    doc.createRange = rects([614, 630]);
    assert.equal(hintLines(hint), 2);
  } finally {
    doc.createRange = original;
  }
  assert.equal(hintLines(null), 1);
});

test('five exchange lines down to 700 px of height, four under it', () => {
  assert.match(
    css,
    /@media \(max-height: 699px\) and \(min-height: 481px\) \{\s*#jarvis-talk \{\s*--exchange-lines: 4;/,
  );
  assert.doesNotMatch(css, /max-height: 800px/);
});

test('a soft round darkening under the talk orb: 1.5 times its size, at most 0.6 black', () => {
  assert.match(
    css,
    /radial-gradient\(\s*circle var\(--jarvis-orb-r, 0px\) at var\(--jarvis-orb-x, 50%\)\s*var\(--jarvis-orb-y, 0px\),\s*rgba\(0, 0, 0, 0\.6\) 0%/,
  );
  const alphas = [
    ...css.matchAll(
      /circle var\(--jarvis-orb-r[\s\S]*?\)\s*,\s*radial-gradient/g,
    ),
  ][0][0]
    .match(/rgba\(0, 0, 0, ([\d.]+)\)/g)
    .map((x) => Number(x.match(/([\d.]+)\)$/)[1]));
  assert.ok(Math.max(...alphas) <= 0.6);
  assert.match(dock, /const ORB_SHADE = 1\.5;/);
  assert.match(
    dock,
    /'--jarvis-orb-r': `\$\{Math\.round\(\(place\.size \* ORB_SHADE\) \/ 2\)\}px`/,
  );
});
