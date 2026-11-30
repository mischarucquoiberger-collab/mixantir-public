// Every state agency whose cameras the state packs show is credited in the
// Data attribution list; Idaho's credit carries its not-for-profit clause,
// and the Oregon credit keeps ODOT's courtesy line.
//
// Run with: npm test   (node --test)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DATA_CREDITS, creditsFromMarkup } from './dataCredits.js';

/** key -> the agency the credit must name. */
const AGENCIES = {
  'drivenc-cctv': 'North Carolina Department of Transportation',
  'idaho-511-cctv': 'Idaho Transportation Department',
  'ga-511-cctv': 'Georgia Department of Transportation',
  'udot-cctv': 'Utah Department of Transportation',
  'az-511-cctv': 'Arizona Department of Transportation',
  'nevada-511-cctv': 'Nevada Department of Transportation',
  'la-511-cctv': 'Louisiana Department of Transportation and Development',
};
const entryOf = (key) => DATA_CREDITS.find((entry) => entry.key === key);

test('each state agency is credited', () => {
  for (const [key, agency] of Object.entries(AGENCIES)) {
    const entry = entryOf(key);
    assert.ok(entry, `${key} has no credit`);
    assert.ok(entry.html.includes(agency), key);
    assert.equal(entry.html.match(/<a\b/g)?.length ?? 0, 2, key);
    for (const link of entry.html.match(/<a\b[^>]*>/g))
      assert.match(link, /target="_blank" rel="noopener"/, key);
  }
  assert.ok(
    entryOf('idaho-511-cctv').html.includes(
      'not to be sold or distributed for profit',
    ),
  );
  assert.ok(entryOf('tripcheck-cctv').html.includes('camera courtesy of ODOT'));
});

test('the credits render as list entries', () => {
  for (const key of Object.keys(AGENCIES)) {
    const credits = creditsFromMarkup(entryOf(key).html);
    assert.equal(credits.length, 2, key);
    assert.ok(
      credits.every((credit) => credit.inline === false),
      `${key} belongs in the attribution list`,
    );
  }
});
