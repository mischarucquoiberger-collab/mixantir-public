// His column's measure in the app (src/jarvis/talk/mount.js freeBand and
// measureValue): the smaller of his 60ch and the free band between the open
// side panels (their inner edges less 24 px), never under 30ch; and the
// mount lays it out again when a panel changes and when the talk opens.
import '../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  MEASURE_GAP_PX,
  MEASURE_MAX,
  MEASURE_MIN,
  PANEL_SELECTOR,
  freeBand,
  measureValue,
} from './mount.js';

const band = { top: 500, bottom: 830 };
const panel = (left, right, top = 200, bottom = 760) => ({
  left,
  right,
  top,
  bottom,
});

test('no side panel beside the talk: his own 60ch stands', () => {
  assert.equal(freeBand({ width: 1440, ...band, panels: [] }), null);
  assert.equal(measureValue(null), null);
  // A panel above the talk (the left utilities at 1440x900) does not count.
  assert.equal(
    freeBand({ width: 1440, ...band, panels: [panel(100, 460, 194, 451)] }),
    null,
  );
  // A collapsed or hidden panel (no box) does not count.
  assert.equal(
    freeBand({ width: 1440, ...band, panels: [panel(900, 900)] }),
    null,
  );
});

test('one panel: the widest column centred on the window, 24 px from its inner edge', () => {
  // The camera panel at 1220x756: its inner edge 790, the centre 610.
  const px = freeBand({ width: 1220, ...band, panels: [panel(790, 1120)] });
  assert.equal(px, 2 * (790 - 610 - MEASURE_GAP_PX));
  // On the left the same, mirrored.
  assert.equal(
    freeBand({ width: 1220, ...band, panels: [panel(100, 430)] }),
    2 * (610 - 430 - MEASURE_GAP_PX),
  );
});

test('both panels: the nearer inner edge decides, so the centred column touches neither', () => {
  const px = freeBand({
    width: 1440,
    ...band,
    panels: [panel(100, 520), panel(1010, 1340)],
  });
  assert.equal(px, 2 * Math.min(720 - 520, 1010 - 720) - 2 * MEASURE_GAP_PX);
  assert.equal(px, 352);
});

test('a panel over the centre gives 0, and the value keeps the floor of 30ch', () => {
  assert.equal(
    freeBand({ width: 1024, ...band, panels: [panel(400, 900)] }),
    0,
  );
  assert.equal(
    measureValue(0),
    `max(${MEASURE_MIN}, min(${MEASURE_MAX}, 0px))`,
  );
  assert.equal(MEASURE_MIN, '30ch');
  assert.equal(MEASURE_MAX, '60ch');
  assert.equal(measureValue(312.7), 'max(30ch, min(60ch, 312px))');
});

test('the mount lays the measure out on its root, again on a resize and when the talk opens', () => {
  const source = readFileSync(new URL('./mount.js', import.meta.url), 'utf8');
  assert.equal(PANEL_SELECTOR, '[data-panel-id]');
  assert.match(source, /root\.style\.setProperty\('--measure', value\)/);
  assert.match(source, /on\(win, 'resize', \(\) => askLayout\(\)\)/);
  assert.match(
    source,
    /new win\.ResizeObserver\(\(\) => askLayout\(\)\)/,
    'a panel that opens, closes or changes its width',
  );
  assert.match(
    source,
    /change === 'expanded' && face\.expanded\) layout\(\)/,
    'the talk opening',
  );
  assert.match(source, /--jarvis-rows-bottom/);
});
