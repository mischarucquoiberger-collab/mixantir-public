// An Escape that Jarvis took (it stopped an answer or closed his talk, and
// prevented the key's default) is not also the end of flight tracking or of
// the directions' armed mode (SPEC 27.4.6: one key, one thing). The two
// document handlers are run here from their own source, with stubs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

function handler(path, stubs) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const found = source.match(
    /function _onKeyDown\((\w+)\) \{[\s\S]*?\n {2}\}\n/,
  );
  assert.ok(found, `${path} has its _onKeyDown`);
  const names = Object.keys(stubs);
  return new Function(...names, `${found[0]}; return _onKeyDown;`)(
    ...names.map((name) => stubs[name]),
  );
}
const escape = (taken) => ({ key: 'Escape', defaultPrevented: taken });

test('flight tracking: an Escape already taken keeps the tracked flight; a free one ends it', () => {
  const cleared = [];
  const onKeyDown = handler('../../layers/flights/tracking.js', {
    flightState: { _trackedIcao: 'abc123' },
    _cancelPendingTrackingRestore: () => {},
    _clearTracking: (...args) => cleared.push(args),
  });
  onKeyDown(escape(true));
  assert.equal(cleared.length, 0);
  onKeyDown(escape(false));
  assert.equal(cleared.length, 1);
});

test('directions: an Escape already taken keeps the armed mode and the step; a free one disarms', () => {
  const log = [];
  const make = (armed, step) =>
    handler('../../layers/directions/index.js', {
      _armed: armed,
      _selectedStep: step,
      disarm: () => log.push('disarm'),
      notifyRow: () => log.push('row'),
      _clearStepSelection: () => log.push('step'),
    });
  make(true, null)(escape(true));
  make(false, 2)(escape(true));
  assert.deepEqual(log, []);
  make(true, null)(escape(false));
  make(false, 2)(escape(false));
  assert.deepEqual(log, ['disarm', 'row', 'step']);
});
