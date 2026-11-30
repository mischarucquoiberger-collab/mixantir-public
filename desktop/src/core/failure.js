// Turns a failure into a title, a plain-language explanation and buttons
// (T08). The reader is not a programmer: plain words, no codes.

/**
 * Reads a hint from the last lines of the server's output.
 * @param {unknown[]} lines
 * @returns {'port-in-use'|'no-access'|'missing-deps'|null}
 */
export function classifyServerLog(lines) {
  const text = Array.isArray(lines)
    ? lines.filter((line) => typeof line === 'string')
    : [];
  if (text.some((line) => /EADDRINUSE|already in use/i.test(line))) {
    return 'port-in-use';
  }
  if (text.some((line) => /EPERM|operation not permitted/i.test(line))) {
    return 'no-access';
  }
  if (
    text.some((line) =>
      /ERR_MODULE_NOT_FOUND|Cannot find package|Cannot find module/.test(line),
    )
  ) {
    return 'missing-deps';
  }
  return null;
}

const where = (failure) =>
  typeof failure?.path === 'string' && failure.path !== ''
    ? failure.path
    : 'its folder';

const TEXTS = {
  'no-project-configured': () => ({
    title: 'Where is Mixantir?',
    body: 'This app runs Mixantir from its folder on your Mac, and it does not know where that folder is.',
    actions: ['choose-folder', 'quit'],
  }),
  'project-missing': (f) => ({
    title: 'The Mixantir folder was not found',
    body: `Looked for: ${where(f)}. If you moved or renamed it, choose it again.`,
    actions: ['choose-folder', 'retry', 'quit'],
  }),
  'project-not-gev': (f) => ({
    title: 'That folder is not Mixantir',
    body: `${where(f)} does not contain Mixantir. Choose the folder that has it.`,
    actions: ['choose-folder', 'quit'],
  }),
  'project-no-access': (f) => ({
    title: 'macOS has not allowed access to the folder',
    body: `Mixantir is in ${where(f)}, and macOS is blocking this app from reading it. Open Privacy Settings, choose Files and Folders, switch on the folder for Mixantir, then try again.`,
    actions: ['open-privacy-settings', 'retry', 'quit'],
  }),
  'project-no-deps': (f) => ({
    title: 'Mixantir is not installed yet',
    body: `The folder ${where(f)} has not been set up. In Terminal, run: cd "${where(f)}" && npm install. Then try again.`,
    actions: ['retry', 'open-project', 'quit'],
  }),
  'project-read-only': (f) => ({
    title: 'The Mixantir folder cannot be changed',
    body: `Mixantir keeps its cache and its settings in ${where(f)}, and that folder is read-only. Make it writable, then try again.`,
    actions: ['retry', 'open-project', 'quit'],
  }),
  'no-port': (f) => ({
    title: 'No free port',
    body:
      Number.isInteger(f?.firstPort) && Number.isInteger(f?.lastPort)
        ? `Ports ${f.firstPort} to ${f.lastPort} are all in use by other programs. Close one of them and try again.`
        : 'All the ports this app can use are in use by other programs. Close one of them and try again.',
    actions: ['retry', 'quit'],
  }),
  'server-start-failed': () => ({
    title: 'Mixantir could not start',
    body: 'The server stopped while starting. The last lines of its log are below.',
    actions: ['retry', 'open-logs', 'quit'],
  }),
  'server-ready-timeout': () => ({
    title: 'Mixantir is taking too long to start',
    body: 'The server did not become ready in 90 seconds. The last lines of its log are below.',
    actions: ['retry', 'open-logs', 'quit'],
  }),
  'server-exited': () => ({
    title: 'Mixantir stopped',
    body: 'The server behind this window stopped unexpectedly. Your settings are safe. Try again to restart it.',
    actions: ['retry', 'open-logs', 'quit'],
  }),
  'attached-server-gone': () => ({
    title: 'The Mixantir server was stopped',
    body: 'This window was using a server that was started somewhere else (for example in Terminal), and it has been stopped. Try again to start it here.',
    actions: ['retry', 'quit'],
  }),
  'page-load-failed': () => ({
    title: 'The page did not load',
    body: 'The server is running, but the page did not load.',
    actions: ['retry', 'open-in-browser', 'open-logs', 'quit'],
  }),
  'page-crashed': () => ({
    title: 'The page keeps crashing',
    body: 'The Mixantir window crashed three times in a row. The server is still running. Try again, or open it in your browser.',
    actions: ['retry', 'open-in-browser', 'open-logs', 'quit'],
  }),
};

const UNKNOWN = () => ({
  title: 'Mixantir could not start',
  body: 'Something went wrong while starting. The last lines of its log are below.',
  actions: ['retry', 'open-logs', 'quit'],
});

/**
 * The words and buttons for a failure. Never throws; an unknown kind gets
 * a general text.
 * @param {{ kind: string, path?: string, port?: number, firstPort?: number, lastPort?: number,
 *   cause?: string, exitCode?: number|null, signal?: string|null, tail?: string[] }} failure
 * @returns {{ title: string, body: string, actions: string[] }}
 */
export function describeFailure(failure) {
  const kind = failure?.kind;
  const make = Object.hasOwn(TEXTS, kind) ? TEXTS[kind] : UNKNOWN;
  return make(failure);
}
