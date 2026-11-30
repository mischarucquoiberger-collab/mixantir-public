import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  isTrustedPromptSender,
  normalizePromptRequest,
} from '../src/core/promptRequest.js';

const APP = 'http://localhost:4173';

test('normalizePromptRequest', () => {
  assert.deepEqual(
    normalizePromptRequest({
      message: 'New scene name',
      defaultValue: 'Scene 1',
    }),
    {
      message: 'New scene name',
      defaultValue: 'Scene 1',
    },
  );
  assert.deepEqual(normalizePromptRequest({}), {
    message: '',
    defaultValue: '',
  });
  const long = normalizePromptRequest({
    message: 'm'.repeat(5000),
    defaultValue: 'd'.repeat(5000),
  });
  assert.equal(long.message.length, 2000);
  assert.equal(long.defaultValue.length, 2000);
  assert.deepEqual(normalizePromptRequest({ message: 42, defaultValue: 7 }), {
    message: '42',
    defaultValue: '7',
  });
});

test('normalizePromptRequest copes with any payload', () => {
  for (const payload of [undefined, null, 'x', 5, []]) {
    assert.deepEqual(normalizePromptRequest(payload), {
      message: '',
      defaultValue: '',
    });
  }
  const hostile = {
    message: {
      toString() {
        throw new Error('no');
      },
    },
  };
  assert.deepEqual(normalizePromptRequest(hostile), {
    message: '',
    defaultValue: '',
  });
  // As in a browser, prompt(null) shows "null".
  assert.equal(normalizePromptRequest({ message: null }).message, 'null');
});

test('normalizePromptRequest does not split a character at the cut', () => {
  const text = 'a'.repeat(1999) + '😀' + 'b';
  const { message } = normalizePromptRequest({ message: text });
  assert.ok(message.length <= 2000);
  assert.equal(message, 'a'.repeat(1999));
});

test('isTrustedPromptSender', () => {
  assert.equal(
    isTrustedPromptSender(
      { frameUrl: 'http://localhost:4173/?x#y', isMainFrame: true },
      APP,
    ),
    true,
  );
  assert.equal(
    isTrustedPromptSender(
      { frameUrl: 'http://localhost:4173/?x#y', isMainFrame: false },
      APP,
    ),
    false,
  );
  assert.equal(
    isTrustedPromptSender(
      { frameUrl: 'https://www.youtube.com/embed/x', isMainFrame: true },
      APP,
    ),
    false,
  );
  assert.equal(
    isTrustedPromptSender({ frameUrl: undefined, isMainFrame: true }, APP),
    false,
  );
  assert.equal(
    isTrustedPromptSender({ frameUrl: 'not a url', isMainFrame: true }, APP),
    false,
  );
  assert.equal(
    isTrustedPromptSender(
      { frameUrl: 'http://localhost:4174/', isMainFrame: true },
      APP,
    ),
    false,
  );
  assert.equal(
    isTrustedPromptSender(
      { frameUrl: 'http://localhost:4173/', isMainFrame: 'yes' },
      APP,
    ),
    false,
  );
  assert.equal(isTrustedPromptSender(null, APP), false);
});
