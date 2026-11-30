// The process that runs the project's own Vite dev server (D1-D5, T04).
// Plain Node: it runs on the Node that `npm run dev` uses or on Electron's
// own, outside the asar archive. Modelled on scripts/pinokio-start.mjs.
//
// It must not set GEV_LAUNCHER, must not read .env, and adds no handler for
// uncaught errors: the server fails the way it does under `npm run dev`.
// (It does add an `uncaughtExceptionMonitor`, which only masks key values in
// the error before Node prints it; Node still prints it and exits 1.)
import { pathToFileURL } from 'node:url';

import { installOutputMask, maskErrorInPlace } from './outputMask.mjs';
import { checkProject } from './projectCheck.mjs';
import { parseChildArgs, resolveViteEntry } from './viteEntry.mjs';

let outputMask = null;
let server = null;
let stopping = false;
let failing = false;

// A close that never ends must not keep the server alive: after an app that
// died (reason 'parent gone') nobody else would end it (R4). Below the
// supervisor's 5 s grace, so a normal stop is still ended by the supervisor.
const STOP_LIMIT_MS = 4000;

function hasChannel() {
  return typeof process.send === 'function' && process.connected === true;
}

function send(message, callback) {
  if (!hasChannel()) return false;
  try {
    process.send(message, callback);
    return true;
  } catch {
    return false;
  }
}

function mask(text) {
  try {
    return outputMask ? outputMask.mask(text) : String(text);
  } catch {
    return '(message withheld: mask error)';
  }
}

/** Exits once what was written so far has left the process. */
function exitAfterFlush(code) {
  let pending = 2;
  const done = () => {
    pending -= 1;
    if (pending === 0) process.exit(code);
  };
  try {
    process.stdout.write('', done);
  } catch {
    done();
  }
  try {
    process.stderr.write('', done);
  } catch {
    done();
  }
}

function reportFailure(error, extra = {}) {
  if (failing) return;
  failing = true;
  if (!outputMask) {
    try {
      outputMask = installOutputMask();
    } catch {
      outputMask = null;
    }
  }
  const message = mask(error?.message ?? String(error));
  const code =
    typeof error?.code === 'string' && error.code !== ''
      ? error.code
      : 'start-failed';
  console.error(`[desktop-server] start failed: ${message}`);
  process.exitCode = 1;
  const fatal = { type: 'fatal', code, message, ...extra };
  // Exiting straight after send can lose the message; the timer guarantees
  // the exit even if the message or the output never drains.
  setTimeout(() => process.exit(1), 1000);
  if (!send(fatal, () => exitAfterFlush(1))) exitAfterFlush(1);
}

async function shutdown(reason) {
  if (stopping || failing) return;
  stopping = true;
  console.log(`[desktop-server] stopping (${reason})`);
  setTimeout(() => {
    console.error(
      `[desktop-server] close took longer than ${STOP_LIMIT_MS} ms; exiting`,
    );
    process.exit(0);
  }, STOP_LIMIT_MS).unref();
  try {
    await server?.close();
  } catch (error) {
    console.error(
      `[desktop-server] close failed: ${mask(error?.message ?? error)}`,
    );
  }
  process.exit(0);
}

async function main() {
  // 1. Arguments.
  let args;
  try {
    args = parseChildArgs(process.argv.slice(2));
  } catch (error) {
    reportFailure(error);
    return;
  }

  // 2. Electron's fork always sets ELECTRON_RUN_AS_NODE; a real Node does not need it (D5).
  if (process.versions.electron === undefined) {
    delete process.env.ELECTRON_RUN_AS_NODE;
  }

  // 3. Exact-value mask, and stop when the parent goes away.
  outputMask = installOutputMask();
  // A monitor does not handle the error: Node still prints it and exits 1,
  // but what it prints (written without stream.write) carries no key value.
  process.on('uncaughtExceptionMonitor', (error) => {
    maskErrorInPlace(error, mask);
  });
  process.on('disconnect', () => {
    shutdown('parent gone');
  });

  // 4. Report before touching the project (D3).
  send({
    type: 'status',
    phase: 'boot',
    node: process.versions.node,
    electron: process.versions.electron ?? null,
    pid: process.pid,
  });

  // 5. The step that may wait for a macOS prompt (D3, D4).
  let check;
  try {
    check = checkProject(args.root);
  } catch (error) {
    reportFailure(error);
    return;
  }
  if (!check.ok) {
    reportFailure(
      Object.assign(
        new Error(`project folder problem: ${check.code} (${check.path})`),
        {
          code: check.code,
        },
      ),
      { path: check.path },
    );
    return;
  }

  try {
    // 6. Open the project.
    process.chdir(check.root);
    const entry = resolveViteEntry(check.root);
    send({
      type: 'status',
      phase: 'project-open',
      root: check.root,
      version: check.version,
    });

    // 7. Only now: a signal during step 5 ends the blocked process at once.
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      process.on(signal, () => {
        shutdown(signal);
      });
    }

    // 8. The project's own Vite.
    const { createServer, version } = await import(pathToFileURL(entry).href);
    send({ type: 'status', phase: 'vite-loaded', vite: version ?? null });

    // 9. Start it the way the project's launchers do (F1), on localhost only (D6).
    server = await createServer({
      root: check.root,
      ...(args.cacheDir ? { cacheDir: args.cacheDir } : {}),
      server: { host: 'localhost', port: args.port, strictPort: true },
    });
    if (stopping) {
      await server.close();
      return;
    }
    await server.listen();
    // A stop that began while the server was starting: never report ready.
    if (stopping) return;
    server.printUrls();
  } catch (error) {
    if (stopping) return;
    reportFailure(error);
    return;
  }

  // 10. Ready.
  if (stopping) return;
  console.log(`[desktop-server] ready on http://localhost:${args.port}/`);
  send({ type: 'ready', port: args.port, root: check.root });
}

main();
