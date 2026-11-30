// The sentence after a row ran (SPEC 27.4.4: "Flying to Paris."), built
// from real rows of the bar's engine (src/ui/omnibarRows.js): the brain
// takes the row's subject, never its title with the verb inside it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createOmnibar, outsideLineRows } from '../../ui/omnibarRows.js';
import { createBrain } from './brain.js';
import { rowSentence } from './words.js';

const t = (text, values) =>
  text.replace(/\{(\w+)\}/g, (all, name) => values?.[name] ?? all);
const LAYERS = [{ id: 'flights', name: 'Live Flights', enabled: false }];
const PARIS = {
  name: 'Paris',
  detail: 'Île-de-France, France',
  latitude: 48.8566,
  longitude: 2.3522,
  type: 'city',
  countryCode: 'FR',
};

test('the engine’s own rows: paris, show flights, > North up, noir', async () => {
  const omnibar = createOmnibar({ layers: LAYERS, jarvis: true });
  const said = {};
  for (const text of ['paris', 'show flights', '> North up', 'noir']) {
    const places = text === 'paris' ? [PARIS] : [];
    const outside = outsideLineRows(omnibar.rows(text, { places }));
    const row = outside.rows[outside.defaultIndex];
    assert.ok(row, `Enter runs a row for ${text}`);
    // What resolveLine answers for it (Omnibar.vue): label and subject.
    const brain = createBrain({
      resolveLine: async () => ({
        ran: true,
        kind: row.kind,
        label: row.label,
        subject: omnibar.subject(row),
      }),
      chat: { ask: async () => ({ ok: false, code: 'ANSWER' }) },
      sentence: (r) => rowSentence(t, r),
    });
    const answer = await brain.ask([{ role: 'user', content: text }]);
    said[text] = answer.text;
    assert.doesNotMatch(answer.text, /\b(Go to|Show|Turn on)\b/, text);
  }
  assert.equal(said.paris, 'Flying to Paris.');
  assert.equal(said['show flights'], 'Done: Live Flights.');
  assert.equal(said['> North up'], 'Done: North up.');
  assert.match(said.noir, /Noir\.$/);
});
