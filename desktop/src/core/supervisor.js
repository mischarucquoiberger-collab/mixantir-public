// Starts, watches and stops the server child (D1, D9, D10, D28, T06).
//
// The child is forked detached, so it leads its own process group and one
// signal to the group stops it together with Vite's esbuild helper. Signals
// go only to a child this supervisor still holds alive, and only to a
// process id that is an integer above 1 (D28).
import { fork } from 'node:child_process';

import { createLineSplitter, createTail, stripAnsi } from './logs.js';

// A child that ended before `ready` is reported once its pipes have closed,
// or this long after its exit, whichever comes first: the esbuild helper
// inherits the error pipe and can hold `close` back.
const CLOSE_SETTLE_MS = 300;
const WITHHELD_LINE = '[desktop] one line withheld (mask error)';

function isSignallablePid(pid) {
  return Number.isInteger(pid) && pid > 1;
}

/** Calls a callback given by the app; a callback that throws is ignored. */
function call(callback, ...args) {
  if (typeof callback !== 'function') return;
  try {
    callback(...args);
  } catch {
    // A faulty listener must never stop the supervisor.
  }
}

/**
 * Creates the supervisor for the server child.
 * @param {{
 *   childScript: string,
 *   env: Record<string, string>,
 *   cwd: string,
 *   execPath?: string,
 *   forkImpl?: typeof fork,
 *   killImpl?: (pid: number, signal: string) => unknown,
 *   redact?: (line: string) => string,
 *   onLine?: (stream: 'out'|'err', line: string) => void,
 *   onStatus?: (message: object) => void,
 *   onExit?: (info: { code: number|null, signal: string|null, expected: boolean }) => void,
 *   readyTimeoutMs?: number,
 *   stopGraceMs?: number,
 *   tailSize?: number,
 * }} options
 * @returns {{
 *   start(options: { projectRoot: string, port: number, cacheDir?: string|null, onStatus?: ((message: object) => void)|null }):
 *     Promise<{ port: number, pid: number, root: string, version: string, node: string }>,
 *   stop(): Promise<{ code: number|null, signal: string|null, forced: boolean } | null>,
 *   isRunning(): boolean,
 *   pid(): number|null,
 *   tail(n?: number): string[],
 * }}
 */
export function createServerSupervisor({
  childScript,
  env,
  cwd,
  execPath = undefined,
  forkImpl = fork,
  killImpl = process.kill,
  redact = (line) => line,
  onLine = () => {},
  onStatus = () => {},
  onExit = () => {},
  readyTimeoutMs = 90_000,
  stopGraceMs = 5_000,
  tailSize = 200,
}) {
  /** The run whose child has not ended yet (or is being stopped). */
  let current = null;
  /** The run started last; its lines are what `tail()` returns. */
  let lastRun = null;

  const failure = (run, code, message, extra = {}) =>
    Object.assign(new Error(message), {
      code,
      ...extra,
      tail: run ? run.tail.lines() : [],
    });

  /** Sends a signal to the child's group under the rule of D28. */
  const signalGroup = (run, signal) => {
    if (run.exited || !isSignallablePid(run.child.pid)) return 'not-sent';
    try {
      killImpl(-run.child.pid, signal);
      return 'sent';
    } catch (error) {
      if (error?.code === 'ESRCH') return 'gone';
      run.emitLine(
        'err',
        `[desktop] could not send ${signal}: ${error?.code ?? error?.message ?? error}`,
      );
      return 'failed';
    }
  };

  const waitForExit = (run, ms) =>
    new Promise((resolve) => {
      if (run.exited) {
        resolve(true);
        return;
      }
      const timer = setTimeout(() => {
        run.exitWaiters.delete(done);
        resolve(false);
      }, ms);
      const done = () => {
        clearTimeout(timer);
        resolve(true);
      };
      run.exitWaiters.add(done);
    });

  /** SIGTERM to the group, the grace period, then SIGKILL (D10). */
  const stopRun = (run) => {
    if (run.stopPromise) return run.stopPromise;
    run.expected = true;
    run.stopPromise = (async () => {
      let forced = false;
      if (!run.exited) {
        const term = signalGroup(run, 'SIGTERM');
        const ended = await waitForExit(run, stopGraceMs);
        if (!ended && term !== 'gone') {
          const kill = signalGroup(run, 'SIGKILL');
          if (kill === 'sent') {
            forced = true;
            await waitForExit(run, stopGraceMs);
          }
        }
      }
      // A child that has still not ended (no signal could be sent) is let
      // go: nothing more can be done for it from here.
      if (current === run) current = null;
      if (!run.settled) {
        run.reject(
          failure(run, 'child-exit', 'the server was stopped while starting', {
            exitCode: run.exitInfo?.code ?? null,
            signal: run.exitInfo?.signal ?? null,
            fatal: run.fatal,
          }),
        );
      }
      return {
        code: run.exitInfo?.code ?? null,
        signal: run.exitInfo?.signal ?? null,
        forced,
      };
    })();
    return run.stopPromise;
  };

  const start = ({
    projectRoot,
    port,
    cacheDir = null,
    onStatus: onStartStatus = null,
  } = {}) => {
    if (current && !current.exited) {
      return Promise.reject(
        failure(lastRun, 'already-running', 'the server is already running'),
      );
    }

    const run = {
      child: null,
      tail: createTail(tailSize),
      exited: false,
      exitInfo: null,
      exitWaiters: new Set(),
      ready: false,
      expected: false,
      settled: false,
      stopPromise: null,
      readyTimer: null,
      settleTimer: null,
      node: null,
      root: null,
      version: null,
      fatal: null,
      resolve: null,
      reject: null,
      emitLine: null,
    };
    lastRun = run;

    const promise = new Promise((resolve, reject) => {
      run.resolve = (value) => {
        if (run.settled) return;
        run.settled = true;
        clearTimeout(run.readyTimer);
        resolve(value);
      };
      run.reject = (error) => {
        if (run.settled) return;
        run.settled = true;
        clearTimeout(run.readyTimer);
        reject(error);
      };
    });

    run.emitLine = (stream, raw) => {
      let line;
      try {
        line = String(redact(stripAnsi(raw)));
      } catch {
        line = WITHHELD_LINE;
      }
      run.tail.push(line);
      call(onLine, stream, line);
    };

    const args = ['--root', String(projectRoot), '--port', String(port)];
    if (cacheDir) args.push('--cache-dir', String(cacheDir));
    const options = {
      cwd,
      env,
      execArgv: [],
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      ...(execPath ? { execPath } : {}),
    };

    let child;
    try {
      child = forkImpl(childScript, args, options);
    } catch (error) {
      run.exited = true;
      run.reject(
        failure(
          run,
          'spawn-failed',
          `could not start the server: ${error?.message ?? error}`,
          { cause: error },
        ),
      );
      return promise;
    }
    run.child = child;
    current = run;

    const markExited = (code, signal) => {
      if (run.exited) return false;
      run.exited = true;
      run.exitInfo = { code, signal };
      clearTimeout(run.readyTimer);
      if (current === run) current = null;
      for (const done of run.exitWaiters) done();
      run.exitWaiters.clear();
      return true;
    };

    for (const [name, stream] of [
      ['out', child.stdout],
      ['err', child.stderr],
    ]) {
      if (!stream) continue;
      const splitter = createLineSplitter();
      stream.on('data', (chunk) => {
        for (const line of splitter.feed(chunk)) run.emitLine(name, line);
      });
      stream.on('end', () => {
        for (const line of splitter.flush()) run.emitLine(name, line);
      });
      stream.on('error', () => {});
    }

    child.on('message', (message) => {
      if (!message || typeof message !== 'object') return;
      if (message.type === 'status') {
        if (message.phase === 'boot') {
          run.node = message.node ?? null;
        } else if (message.phase === 'project-open') {
          run.root = message.root ?? null;
          run.version = message.version ?? null;
          // D9: the limit counts from here, not from the fork.
          if (!run.settled && !run.exited && run.readyTimer === null) {
            run.readyTimer = setTimeout(() => {
              if (run.settled || run.exited) return;
              run.reject(
                failure(
                  run,
                  'ready-timeout',
                  `the server did not become ready in ${readyTimeoutMs} ms`,
                ),
              );
              stopRun(run).catch(() => {});
            }, readyTimeoutMs);
          }
        }
        call(onStatus, message);
        if (!run.settled) call(onStartStatus, message);
        return;
      }
      if (message.type === 'fatal') {
        run.fatal = message;
        return;
      }
      if (message.type === 'ready') {
        // A stop that began during the start wins over a late `ready`.
        if (run.settled || run.exited || run.expected) return;
        run.ready = true;
        run.resolve({
          port,
          pid: child.pid,
          root: run.root ?? message.root ?? null,
          version: run.version,
          node: run.node,
        });
      }
    });

    const settleChildExit = () => {
      clearTimeout(run.settleTimer);
      run.settleTimer = null;
      if (run.settled) return;
      const { code, signal } = run.exitInfo ?? { code: null, signal: null };
      run.reject(
        failure(
          run,
          'child-exit',
          `the server stopped while starting (${signal ? `signal ${signal}` : `exit code ${code}`})`,
          { exitCode: code, signal, fatal: run.fatal },
        ),
      );
    };

    child.on('exit', (code, signal) => {
      if (!markExited(code ?? null, signal ?? null)) return;
      if (run.ready) {
        call(onExit, {
          code: code ?? null,
          signal: signal ?? null,
          expected: run.expected,
        });
        return;
      }
      if (!run.settled) {
        run.settleTimer = setTimeout(settleChildExit, CLOSE_SETTLE_MS);
      }
    });

    child.on('close', () => {
      if (run.settleTimer) settleChildExit();
    });

    child.on('error', (error) => {
      // No process id means no process: the binary could not be run.
      const noProcess = child.pid === undefined;
      if (noProcess) markExited(null, null);
      if (!run.settled) {
        run.reject(
          failure(
            run,
            'spawn-failed',
            `could not start the server: ${error?.message ?? error}`,
            { cause: error },
          ),
        );
        if (!noProcess) stopRun(run).catch(() => {});
        return;
      }
      run.emitLine(
        'err',
        `[desktop] server process error: ${error?.message ?? error}`,
      );
    });

    return promise;
  };

  return {
    start,
    async stop() {
      if (!current) return null;
      if (current.exited) {
        current = null;
        return null;
      }
      return stopRun(current);
    },
    isRunning() {
      return Boolean(current && !current.exited);
    },
    pid() {
      if (!current || current.exited) return null;
      return current.child?.pid ?? null;
    },
    tail(n = tailSize) {
      return lastRun ? lastRun.tail.lines(n) : [];
    },
  };
}
