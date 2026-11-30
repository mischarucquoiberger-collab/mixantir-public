// The start sequence (D3, D4, D7-D9, T08). Every dependency is injected and
// none of them reads a file: the project folder is read only by the server
// child, which reports what it found.
import { classifyServerLog } from './failure.js';
import { candidatePorts, planPort } from './ports.js';
import { isProbeablePath } from './probe.js';

export const PERMISSION_HINT =
  'macOS may be asking for permission to open the folder that contains Mixantir. Choose Allow.';

const STATUS_LOOKING = 'Looking for Mixantir…';
const STATUS_OPENING = 'Opening the project folder…';
const STATUS_STARTING = 'Starting Mixantir…';

const CONFIRM_TRIES = 3;
const CONFIRM_PAUSE_MS = 200;

const FOLDER_FAILURES = {
  missing: 'project-missing',
  'no-access': 'project-no-access',
  'not-gev': 'project-not-gev',
  'no-deps': 'project-no-deps',
  'read-only': 'project-read-only',
};

/** Calls a callback given by the app; a callback that throws is ignored. */
function call(callback, ...args) {
  if (typeof callback !== 'function') return;
  try {
    callback(...args);
  } catch {
    // The splash may be gone; the start goes on.
  }
}

/** Drops the fields that are undefined, so failures stay easy to read. */
function compact(object) {
  return Object.fromEntries(
    Object.entries(object).filter(([, value]) => value !== undefined),
  );
}

function noticeFor(plan, preferred) {
  if (plan.port === preferred) return null;
  if (plan.freePort !== undefined) {
    return `Mixantir is already running for this folder on port ${plan.port}, so the app uses that server instead of starting a second one. Settings saved in the app are kept separately for each port.`;
  }
  const first = plan.skipped[0];
  const taken = first?.port ?? preferred;
  if (first?.reason === 'other-gev') {
    return `Port ${taken} is serving a different copy of Mixantir, so this one is running on port ${plan.port}. Settings saved in the app are kept separately for each port.`;
  }
  return `Port ${taken} is in use by another program, so Mixantir is running on port ${plan.port}. Settings saved in the app are kept separately for each port.`;
}

/**
 * Finds or starts the dev server for the configured project folder.
 * @param {{
 *   settings: { projectRoot: string|null, port: number, viteCacheDir?: string|null },
 *   probeServer: (options: { port: number, projectRoot: string|null, timeoutMs?: number }) => Promise<{ kind: string, version?: string }>,
 *   isPortFree: (port: number) => Promise<boolean>,
 *   supervisor: { start: Function, stop: Function, tail?: Function },
 *   setStatus: (text: string) => void,
 *   setHint: (text: string|null) => void,
 *   hintDelayMs?: number,
 *   timers?: { setTimeout: Function, clearTimeout: Function },
 *   wait?: (ms: number) => Promise<void>,
 * }} options
 * @returns {Promise<{ ok: true, mode: 'attached'|'owned', port: number, origin: string, url: string,
 *   projectRoot: string, version: string, node: string|null, notice: string|null }
 *   | { ok: false, failure: object }>}
 */
export async function runStartup({
  settings,
  probeServer,
  isPortFree,
  supervisor,
  setStatus,
  setHint,
  hintDelayMs = 2000,
  timers = globalThis,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  // 1. Is a folder configured at all?
  call(setStatus, STATUS_LOOKING);
  const projectRoot = settings?.projectRoot ?? null;
  if (projectRoot === null || projectRoot === '') {
    return { ok: false, failure: { kind: 'no-project-configured' } };
  }
  const preferred = settings.port;
  const cacheDir = settings.viteCacheDir ?? null;

  for (let attempt = 1; ; attempt += 1) {
    // 2. Which port, and is this folder's server already there?
    const plan = await planPort({
      preferred,
      probe: (port, options) => probeServer({ port, projectRoot, ...options }),
      isFree: isPortFree,
    });
    if (plan.action === 'none') {
      const candidates = candidatePorts(preferred);
      return {
        ok: false,
        failure: {
          kind: 'no-port',
          firstPort: candidates[0] ?? preferred,
          lastPort: candidates.at(-1) ?? preferred,
        },
      };
    }
    const notice = noticeFor(plan, preferred);
    const origin = `http://localhost:${plan.port}`;

    // 3. Attach: nothing else is touched.
    if (plan.action === 'attach') {
      return {
        ok: true,
        mode: 'attached',
        port: plan.port,
        origin,
        url: `${origin}/`,
        projectRoot,
        version: plan.version,
        node: null,
        notice,
      };
    }

    // 4. Start our own server; show the macOS hint if opening the folder
    // takes longer than hintDelayMs (D3).
    call(setStatus, STATUS_OPENING);
    let hintShown = false;
    let opened = false;
    let hintTimer = timers.setTimeout(() => {
      hintTimer = null;
      if (opened) return;
      hintShown = true;
      call(setHint, PERMISSION_HINT);
    }, hintDelayMs);
    const clearHint = () => {
      if (hintTimer !== null) {
        timers.clearTimeout(hintTimer);
        hintTimer = null;
      }
      if (hintShown) {
        hintShown = false;
        call(setHint, null);
      }
    };
    const onStatus = (message) => {
      if (message?.phase !== 'project-open' || opened) return;
      opened = true;
      clearHint();
      call(setStatus, STATUS_STARTING);
    };

    let started;
    try {
      started = await supervisor.start({
        projectRoot,
        port: plan.port,
        cacheDir,
        onStatus,
      });
    } catch (error) {
      // 5. Why did it not start?
      if (error?.code === 'ready-timeout') {
        return {
          ok: false,
          failure: { kind: 'server-ready-timeout', tail: error.tail ?? [] },
        };
      }
      const fatal = error?.fatal ?? null;
      if (
        error?.code === 'child-exit' &&
        Object.hasOwn(FOLDER_FAILURES, fatal?.code)
      ) {
        return {
          ok: false,
          failure: {
            kind: FOLDER_FAILURES[fatal.code],
            path: fatal.path ?? projectRoot,
          },
        };
      }
      const hint = classifyServerLog([
        ...(Array.isArray(error?.tail) ? error.tail : []),
        fatal?.message,
      ]);
      if (hint === 'port-in-use' && attempt === 1) continue;
      if (hint === 'no-access') {
        return {
          ok: false,
          failure: { kind: 'project-no-access', path: projectRoot },
        };
      }
      if (hint === 'missing-deps') {
        return {
          ok: false,
          failure: { kind: 'project-no-deps', path: projectRoot },
        };
      }
      return {
        ok: false,
        failure: compact({
          kind: 'server-start-failed',
          cause: error?.code ?? 'start-failed',
          exitCode: error?.exitCode,
          signal: error?.signal,
          tail: Array.isArray(error?.tail) ? error.tail : [],
        }),
      };
    } finally {
      clearHint();
    }

    // 6. Confirm over HTTP, through the network stack the window will use.
    const root = started?.root ?? projectRoot;
    const port = started?.port ?? plan.port;
    const acceptOther = !isProbeablePath(root);
    let confirmed = false;
    for (let tries = 0; tries < CONFIRM_TRIES && !confirmed; tries += 1) {
      if (tries > 0) await wait(CONFIRM_PAUSE_MS);
      let answer;
      try {
        answer = await probeServer({ port, projectRoot: root });
      } catch {
        answer = null;
      }
      confirmed =
        answer?.kind === 'gev-same-root' ||
        (acceptOther && answer?.kind === 'gev-other-root');
    }
    if (!confirmed) {
      let tail = [];
      try {
        tail = typeof supervisor.tail === 'function' ? supervisor.tail() : [];
      } catch {
        tail = [];
      }
      try {
        await supervisor.stop();
      } catch {
        // The failure screen is shown either way.
      }
      return {
        ok: false,
        failure: { kind: 'server-start-failed', cause: 'not-confirmed', tail },
      };
    }

    // 7. Ready.
    const ownOrigin = `http://localhost:${port}`;
    return {
      ok: true,
      mode: 'owned',
      port,
      origin: ownOrigin,
      url: `${ownOrigin}/`,
      projectRoot: root,
      version: started?.version ?? null,
      node: started?.node ?? null,
      notice: noticeFor({ ...plan, port }, preferred),
    };
  }
}
