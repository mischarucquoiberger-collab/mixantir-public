import { test } from 'node:test';
import assert from 'node:assert/strict';

import { classifyServerLog, describeFailure } from '../src/core/failure.js';

const PATH = '/Users/x/Desktop/gods-eye-view';

const TABLE = [
  {
    kind: 'no-project-configured',
    title: 'Where is Mixantir?',
    body: 'This app runs Mixantir from its folder on your Mac, and it does not know where that folder is.',
    actions: ['choose-folder', 'quit'],
  },
  {
    kind: 'project-missing',
    title: 'The Mixantir folder was not found',
    body: `Looked for: ${PATH}. If you moved or renamed it, choose it again.`,
    actions: ['choose-folder', 'retry', 'quit'],
  },
  {
    kind: 'project-not-gev',
    title: 'That folder is not Mixantir',
    body: `${PATH} does not contain Mixantir. Choose the folder that has it.`,
    actions: ['choose-folder', 'quit'],
  },
  {
    kind: 'project-no-access',
    title: 'macOS has not allowed access to the folder',
    body: `Mixantir is in ${PATH}, and macOS is blocking this app from reading it. Open Privacy Settings, choose Files and Folders, switch on the folder for Mixantir, then try again.`,
    actions: ['open-privacy-settings', 'retry', 'quit'],
  },
  {
    kind: 'project-no-deps',
    title: 'Mixantir is not installed yet',
    body: `The folder ${PATH} has not been set up. In Terminal, run: cd "${PATH}" && npm install. Then try again.`,
    actions: ['retry', 'open-project', 'quit'],
  },
  {
    kind: 'project-read-only',
    title: 'The Mixantir folder cannot be changed',
    body: `Mixantir keeps its cache and its settings in ${PATH}, and that folder is read-only. Make it writable, then try again.`,
    actions: ['retry', 'open-project', 'quit'],
  },
  {
    kind: 'no-port',
    title: 'No free port',
    body: 'Ports 4173 to 4193 are all in use by other programs. Close one of them and try again.',
    actions: ['retry', 'quit'],
  },
  {
    kind: 'server-start-failed',
    title: 'Mixantir could not start',
    body: 'The server stopped while starting. The last lines of its log are below.',
    actions: ['retry', 'open-logs', 'quit'],
  },
  {
    kind: 'server-ready-timeout',
    title: 'Mixantir is taking too long to start',
    body: 'The server did not become ready in 90 seconds. The last lines of its log are below.',
    actions: ['retry', 'open-logs', 'quit'],
  },
  {
    kind: 'server-exited',
    title: 'Mixantir stopped',
    body: 'The server behind this window stopped unexpectedly. Your settings are safe. Try again to restart it.',
    actions: ['retry', 'open-logs', 'quit'],
  },
  {
    kind: 'attached-server-gone',
    title: 'The Mixantir server was stopped',
    body: 'This window was using a server that was started somewhere else (for example in Terminal), and it has been stopped. Try again to start it here.',
    actions: ['retry', 'quit'],
  },
  {
    kind: 'page-load-failed',
    title: 'The page did not load',
    body: 'The server is running, but the page did not load.',
    actions: ['retry', 'open-in-browser', 'open-logs', 'quit'],
  },
  {
    kind: 'page-crashed',
    title: 'The page keeps crashing',
    body: 'The Mixantir window crashed three times in a row. The server is still running. Try again, or open it in your browser.',
    actions: ['retry', 'open-in-browser', 'open-logs', 'quit'],
  },
];

test('describeFailure covers every kind', () => {
  for (const row of TABLE) {
    const described = describeFailure({
      kind: row.kind,
      path: PATH,
      firstPort: 4173,
      lastPort: 4193,
    });
    assert.deepEqual(
      described,
      { title: row.title, body: row.body, actions: row.actions },
      row.kind,
    );
    if (row.body.includes(PATH)) assert.ok(described.body.includes(PATH));
  }
});

test('describeFailure returns fresh action arrays', () => {
  const first = describeFailure({ kind: 'server-exited' });
  first.actions.push('changed');
  assert.deepEqual(describeFailure({ kind: 'server-exited' }).actions, [
    'retry',
    'open-logs',
    'quit',
  ]);
});

test('describeFailure never throws on an unknown or missing kind', () => {
  for (const failure of [{ kind: 'something-new' }, {}, null, undefined]) {
    const described = describeFailure(failure);
    assert.equal(typeof described.title, 'string');
    assert.equal(typeof described.body, 'string');
    assert.ok(described.actions.includes('quit'));
  }
});

test('describeFailure without a path or ports still reads as a sentence', () => {
  const missing = describeFailure({ kind: 'project-missing' });
  assert.ok(!missing.body.includes('undefined'));
  const noPort = describeFailure({ kind: 'no-port' });
  assert.ok(!noPort.body.includes('undefined'));
});

test('classifyServerLog', () => {
  assert.equal(
    classifyServerLog([
      'Error: listen EADDRINUSE: address already in use 127.0.0.1:4173',
    ]),
    'port-in-use',
  );
  assert.equal(
    classifyServerLog(['Error: Port 4173 is already in use']),
    'port-in-use',
  );
  assert.equal(
    classifyServerLog([
      "Error: EPERM: operation not permitted, open '/Users/x/Desktop/g/package.json'",
    ]),
    'no-access',
  );
  assert.equal(
    classifyServerLog(['Operation Not Permitted while reading']),
    'no-access',
  );
  assert.equal(
    classifyServerLog([
      "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'vite'",
    ]),
    'missing-deps',
  );
  assert.equal(
    classifyServerLog(["Error: Cannot find module '/x/y.js'"]),
    'missing-deps',
  );
  assert.equal(classifyServerLog(['hello', undefined]), null);
  assert.equal(classifyServerLog([]), null);
  assert.equal(classifyServerLog(undefined), null);
  assert.equal(classifyServerLog([42, null, { a: 1 }]), null);
});
