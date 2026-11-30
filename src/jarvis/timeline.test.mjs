// The exact numbers and words of SPEC 24.5, which the other builders code
// against.
import test from 'node:test';
import assert from 'node:assert/strict';
import { GREETING, JARVIS_LEVELS, JARVIS_TIMES } from './timeline.js';

test('the timeline, the levels and the greeting are SPEC 24.5, less the old fold (26.5.10: his talk folds by its own clock)', () => {
  assert.deepEqual(
    { ...JARVIS_TIMES },
    {
      markMs: 3000,
      introMs: 5000,
      popMs: 4300,
      speakAtMs: 4900,
      afterSpeechMs: 450,
      settleMs: 900,
      silentHoldMs: 4200,
      veilInMs: 500,
      veilOutMs: 700,
    },
  );
  assert.deepEqual({ ...JARVIS_LEVELS }, { veil: 0.72, bed: 0.25, duck: 0.5 });
  assert.equal(
    GREETING,
    "Hi, I'm Jarvis, your personal assistant. You can ask me anything.",
  );
  assert.ok(Object.isFrozen(JARVIS_TIMES) && Object.isFrozen(JARVIS_LEVELS));
});
