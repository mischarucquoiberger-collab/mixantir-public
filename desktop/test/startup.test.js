import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PERMISSION_HINT, runStartup } from '../src/core/startup.js';

const CORE = fileURLToPath(new URL('../src/core/', import.meta.url));
const STARTED = {
  port: 4173,
  pid: 4242,
  root: '/real/gev',
  version: '0.3.0',
  node: '26.9.0',
};
const SAME = { kind: 'gev-same-root', store: 'env-file', version: '0.3.0' };
const OTHER = { kind: 'gev-other-root', store: 'env-file' };
const UNREACHABLE = { kind: 'unreachable', reason: 'refused' };
const PORT_RACE = Object.assign(
  new Error('the server stopped while starting'),
  {
    code: 'child-exit',
    exitCode: 1,
    signal: null,
    fatal: null,
    tail: ['Error: Port 4173 is already in use'],
  },
);

/** A manual clock: callbacks run only when the test advances it. */
function fakeClock() {
  let now = 0;
  let seq = 0;
  const pending = new Map();
  const clock = {
    setTimeout(fn, ms) {
      seq += 1;
      pending.set(seq, { at: now + ms, fn });
      return seq;
    },
    clearTimeout(id) {
      pending.delete(id);
    },
    sleep(ms) {
      return new Promise((resolve) => clock.setTimeout(resolve, ms));
    },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        await new Promise((resolve) => setImmediate(resolve));
        let next = null;
        for (const [id, entry] of pending) {
          if (entry.at <= end && (next === null || entry.at < next[1].at)) {
            next = [id, entry];
          }
        }
        if (next === null) break;
        pending.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = end;
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
  return clock;
}

/**
 * Fakes for every dependency, each recording its calls. `probe(port, state)`
 * decides the probe's answer; `start(options, state)` the supervisor's.
 */
function harness({
  settings = {},
  probe = (port, state) => (state.started ? SAME : UNREACHABLE),
  freePorts = [4173, 4174, 4175],
  start = async () => STARTED,
  timers,
} = {}) {
  const state = {
    started: false,
    probeCalls: [],
    freeCalls: [],
    startCalls: [],
    stopCalls: 0,
    statuses: [],
    hints: [],
  };
  const deps = {
    settings: {
      projectRoot: '/configured/gev',
      port: 4173,
      viteCacheDir: null,
      ...settings,
    },
    probeServer: async (options) => {
      state.probeCalls.push(options);
      return probe(options.port, state, options);
    },
    isPortFree: async (port) => {
      state.freeCalls.push(port);
      return freePorts.includes(port);
    },
    supervisor: {
      start: async (options) => {
        state.startCalls.push(options);
        const result = await start(options, state);
        state.started = true;
        return result;
      },
      stop: async () => {
        state.stopCalls += 1;
        return { code: 0, signal: null, forced: false };
      },
      tail: () => ['last line'],
    },
    setStatus: (text) => state.statuses.push(text),
    setHint: (text) => state.hints.push(text),
    wait: async () => {},
    ...(timers ? { timers } : {}),
  };
  return { deps, state };
}

test('attaches without starting anything', async () => {
  const { deps, state } = harness({ probe: () => SAME });
  assert.deepEqual(await runStartup(deps), {
    ok: true,
    mode: 'attached',
    port: 4173,
    origin: 'http://localhost:4173',
    url: 'http://localhost:4173/',
    projectRoot: '/configured/gev',
    version: '0.3.0',
    node: null,
    notice: null,
  });
  assert.equal(state.startCalls.length, 0);
  assert.equal(state.probeCalls[0].projectRoot, '/configured/gev');
});

test('starts its own server on the preferred port', async () => {
  const { deps, state } = harness();
  const result = await runStartup(deps);
  assert.equal(state.startCalls.length, 1);
  const [call] = state.startCalls;
  assert.equal(call.projectRoot, '/configured/gev');
  assert.equal(call.port, 4173);
  assert.equal(call.cacheDir, null);
  assert.equal(typeof call.onStatus, 'function');
  assert.deepEqual(result, {
    ok: true,
    mode: 'owned',
    port: 4173,
    origin: 'http://localhost:4173',
    url: 'http://localhost:4173/',
    projectRoot: '/real/gev',
    version: '0.3.0',
    node: '26.9.0',
    notice: null,
  });
  // The confirmation asked about the folder the child reported.
  assert.equal(state.probeCalls.at(-1).projectRoot, '/real/gev');
  assert.equal(state.probeCalls.at(-1).port, 4173);
});

test('a server that starts but does not answer as Mixantir is stopped', async () => {
  const { deps, state } = harness({
    probe: (port, s) => (s.started ? { kind: 'not-gev' } : UNREACHABLE),
  });
  const before = () => state.probeCalls.length;
  let probesBeforeStart = null;
  const originalStart = deps.supervisor.start;
  deps.supervisor.start = async (options) => {
    probesBeforeStart = before();
    return originalStart(options);
  };
  const result = await runStartup(deps);
  assert.equal(state.probeCalls.length - probesBeforeStart, 3);
  assert.equal(state.stopCalls, 1);
  assert.equal(result.ok, false);
  assert.equal(result.failure.kind, 'server-start-failed');
});

test('a folder the route cannot carry is confirmed by the first request alone', async () => {
  {
    const { deps, state } = harness({
      start: async () => ({ ...STARTED, root: '/real/g#1' }),
      probe: (port, s) => (s.started ? OTHER : UNREACHABLE),
    });
    const result = await runStartup(deps);
    assert.equal(result.ok, true);
    assert.equal(result.projectRoot, '/real/g#1');
    assert.equal(state.stopCalls, 0);
  }
  {
    const { deps, state } = harness({
      probe: (port, s) => (s.started ? OTHER : UNREACHABLE),
    });
    const result = await runStartup(deps);
    assert.equal(result.ok, false);
    assert.equal(result.failure.kind, 'server-start-failed');
    assert.equal(state.stopCalls, 1);
  }
});

test('passes the test cache folder through', async () => {
  const { deps, state } = harness({ settings: { viteCacheDir: '/tmp/c' } });
  await runStartup(deps);
  assert.equal(state.startCalls[0].cacheDir, '/tmp/c');
});

test('falls back to the next port and says so', async () => {
  const { deps, state } = harness({
    probe: (port, s) => {
      if (port === 4173) return { kind: 'not-gev' };
      return s.started ? SAME : UNREACHABLE;
    },
    freePorts: [4174],
    start: async (options) => ({ ...STARTED, port: options.port }),
  });
  const result = await runStartup(deps);
  assert.equal(result.ok, true);
  assert.equal(result.port, 4174);
  assert.equal(result.origin, 'http://localhost:4174');
  assert.equal(result.url, 'http://localhost:4174/');
  assert.equal(state.startCalls[0].port, 4174);
  assert.equal(
    result.notice,
    'Port 4173 is in use by another program, so Mixantir is running on port 4174. Settings saved in the app are kept separately for each port.',
  );
});

test('names another copy in the notice', async () => {
  const { deps } = harness({
    probe: (port, s) => {
      if (port === 4173) return OTHER;
      return s.started ? SAME : UNREACHABLE;
    },
    freePorts: [4174],
    start: async (options) => ({ ...STARTED, port: options.port }),
  });
  const result = await runStartup(deps);
  assert.equal(result.port, 4174);
  assert.equal(
    result.notice,
    'Port 4173 is serving a different copy of Mixantir, so this one is running on port 4174. Settings saved in the app are kept separately for each port.',
  );
});

test("attaches to this folder's server on a later port and says why", async () => {
  const { deps, state } = harness({
    probe: (port) => (port === 4174 ? SAME : UNREACHABLE),
    freePorts: [4173, 4175, 4176],
  });
  const result = await runStartup(deps);
  assert.equal(result.ok, true);
  assert.equal(result.mode, 'attached');
  assert.equal(result.port, 4174);
  assert.equal(result.url, 'http://localhost:4174/');
  assert.equal(state.startCalls.length, 0);
  assert.equal(
    result.notice,
    'Mixantir is already running for this folder on port 4174, so the app uses that server instead of starting a second one. Settings saved in the app are kept separately for each port.',
  );
});

test('an attach on a fallback port carries the notice too', async () => {
  const { deps } = harness({
    probe: (port) => (port === 4173 ? { kind: 'not-gev' } : SAME),
  });
  const result = await runStartup(deps);
  assert.equal(result.mode, 'attached');
  assert.equal(result.port, 4174);
  assert.match(result.notice, /^Port 4173 is in use by another program/);
});

test('no folder configured', async () => {
  const { deps, state } = harness({ settings: { projectRoot: null } });
  assert.deepEqual(await runStartup(deps), {
    ok: false,
    failure: { kind: 'no-project-configured' },
  });
  assert.equal(state.probeCalls.length, 0);
  assert.equal(state.startCalls.length, 0);
});

test('folder problems map to their own failures', async () => {
  const map = {
    missing: 'project-missing',
    'no-access': 'project-no-access',
    'not-gev': 'project-not-gev',
    'no-deps': 'project-no-deps',
    'read-only': 'project-read-only',
  };
  for (const [code, kind] of Object.entries(map)) {
    const { deps, state } = harness({
      start: async () => {
        throw Object.assign(new Error('child ended'), {
          code: 'child-exit',
          exitCode: 1,
          signal: null,
          fatal: { type: 'fatal', code, message: 'x', path: '/configured/gev' },
          tail: [],
        });
      },
    });
    const result = await runStartup(deps);
    assert.equal(result.ok, false, code);
    assert.equal(result.failure.kind, kind, code);
    assert.equal(result.failure.path, '/configured/gev', code);
    assert.equal(state.startCalls.length, 1, code);
  }
});

test('the permission hint appears when the folder is slow to open', async () => {
  for (const [delay, expectHint] of [
    [2500, true],
    [100, false],
  ]) {
    const clock = fakeClock();
    const { deps, state } = harness({
      timers: clock,
      start: async ({ onStatus }) => {
        onStatus({ type: 'status', phase: 'boot' });
        await clock.sleep(delay);
        onStatus({ type: 'status', phase: 'project-open', root: '/real/gev' });
        return STARTED;
      },
    });
    const running = runStartup(deps);
    await clock.advance(5000);
    const result = await running;
    assert.equal(result.ok, true);
    if (expectHint) {
      assert.deepEqual(state.hints, [PERMISSION_HINT, null]);
    } else {
      assert.ok(
        !state.hints.some((hint) => typeof hint === 'string'),
        JSON.stringify(state.hints),
      );
    }
  }
});

test('the hint goes away when the start fails while it is showing', async () => {
  const clock = fakeClock();
  const { deps, state } = harness({
    timers: clock,
    start: async ({ onStatus }) => {
      onStatus({ type: 'status', phase: 'boot' });
      await clock.sleep(3000);
      throw Object.assign(new Error('gone'), {
        code: 'child-exit',
        exitCode: null,
        signal: 'SIGTERM',
        fatal: null,
        tail: [],
      });
    },
  });
  const running = runStartup(deps);
  await clock.advance(4000);
  const result = await running;
  assert.equal(result.ok, false);
  assert.equal(state.hints[0], PERMISSION_HINT);
  assert.equal(state.hints.at(-1), null);
});

test('the hint timer is cleared after a quick start', async () => {
  const clock = fakeClock();
  const { deps, state } = harness({
    timers: clock,
    start: async ({ onStatus }) => {
      onStatus({ type: 'status', phase: 'boot' });
      return STARTED;
    },
  });
  const result = await runStartup(deps);
  assert.equal(result.ok, true);
  await clock.advance(10000);
  assert.deepEqual(state.hints, []);
});

test('statuses are announced in order', async () => {
  {
    const { deps, state } = harness({
      start: async ({ onStatus }) => {
        onStatus({ type: 'status', phase: 'boot' });
        onStatus({ type: 'status', phase: 'project-open', root: '/real/gev' });
        onStatus({ type: 'status', phase: 'vite-loaded' });
        return STARTED;
      },
    });
    await runStartup(deps);
    assert.deepEqual(state.statuses, [
      'Looking for Mixantir…',
      'Opening the project folder…',
      'Starting Mixantir…',
    ]);
  }
  {
    const { deps, state } = harness({ probe: () => SAME });
    await runStartup(deps);
    assert.deepEqual(state.statuses, ['Looking for Mixantir…']);
  }
});

test('a start timeout is reported with the log tail', async () => {
  const { deps } = harness({
    start: async () => {
      throw Object.assign(new Error('slow'), {
        code: 'ready-timeout',
        tail: ['a', 'b'],
      });
    },
  });
  const result = await runStartup(deps);
  assert.equal(result.ok, false);
  assert.equal(result.failure.kind, 'server-ready-timeout');
  assert.deepEqual(result.failure.tail, ['a', 'b']);
});

test('a port race is retried once', async () => {
  let starts = 0;
  const { deps, state } = harness({
    probe: (port, s) => {
      if (port === 4173) return starts > 0 ? { kind: 'not-gev' } : UNREACHABLE;
      return s.started ? SAME : UNREACHABLE;
    },
    freePorts: [4173, 4174],
    start: async (options) => {
      starts += 1;
      if (starts === 1) throw PORT_RACE;
      return { ...STARTED, port: options.port };
    },
  });
  const result = await runStartup(deps);
  assert.equal(state.startCalls.length, 2);
  assert.equal(state.startCalls[1].port, 4174);
  assert.equal(result.ok, true);
  assert.equal(result.port, 4174);
});

test('a port race is also recognised from the fatal message', async () => {
  let starts = 0;
  const { deps, state } = harness({
    probe: (port, s) => {
      if (port === 4173) return starts > 0 ? { kind: 'not-gev' } : UNREACHABLE;
      return s.started ? SAME : UNREACHABLE;
    },
    freePorts: [4173, 4174],
    start: async (options) => {
      starts += 1;
      if (starts === 1) {
        throw Object.assign(new Error('ended'), {
          code: 'child-exit',
          exitCode: 1,
          signal: null,
          fatal: {
            type: 'fatal',
            code: 'start-failed',
            message: 'Port 4173 is already in use',
          },
          tail: [],
        });
      }
      return { ...STARTED, port: options.port };
    },
  });
  const result = await runStartup(deps);
  assert.equal(state.startCalls.length, 2);
  assert.equal(result.ok, true);
  assert.equal(result.port, 4174);
});

test('a second port failure is final', async () => {
  const { deps, state } = harness({
    start: async () => {
      throw PORT_RACE;
    },
  });
  const result = await runStartup(deps);
  assert.equal(result.ok, false);
  assert.equal(result.failure.kind, 'server-start-failed');
  assert.equal(state.startCalls.length, 2);
});

test('a Node that cannot be run is a start failure', async () => {
  const { deps } = harness({
    start: async () => {
      throw Object.assign(new Error('spawn ENOENT'), {
        code: 'spawn-failed',
        tail: [],
      });
    },
  });
  const result = await runStartup(deps);
  assert.equal(result.ok, false);
  assert.equal(result.failure.kind, 'server-start-failed');
  assert.equal(result.failure.cause, 'spawn-failed');
  assert.deepEqual(result.failure.tail, []);
});

test('a log hint turns an unexplained exit into a folder problem', async () => {
  for (const [line, kind] of [
    [
      "Error: EPERM: operation not permitted, open '/x/package.json'",
      'project-no-access',
    ],
    [
      "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'vite'",
      'project-no-deps',
    ],
  ]) {
    const { deps } = harness({
      start: async () => {
        throw Object.assign(new Error('ended'), {
          code: 'child-exit',
          exitCode: 1,
          signal: null,
          fatal: null,
          tail: [line],
        });
      },
    });
    const result = await runStartup(deps);
    assert.equal(result.failure.kind, kind);
    assert.equal(result.failure.path, '/configured/gev');
  }
});

test('an ordinary start failure keeps its details', async () => {
  const { deps } = harness({
    start: async () => {
      throw Object.assign(new Error('ended'), {
        code: 'child-exit',
        exitCode: 1,
        signal: null,
        fatal: { type: 'fatal', code: 'start-failed', message: 'boom' },
        tail: ['x', 'y'],
      });
    },
  });
  const result = await runStartup(deps);
  assert.equal(result.failure.kind, 'server-start-failed');
  assert.equal(result.failure.cause, 'child-exit');
  assert.equal(result.failure.exitCode, 1);
  assert.deepEqual(result.failure.tail, ['x', 'y']);
});

test('no free port', async () => {
  const { deps, state } = harness({
    probe: () => ({ kind: 'not-gev' }),
    freePorts: [],
  });
  const result = await runStartup(deps);
  assert.equal(result.ok, false);
  assert.equal(result.failure.kind, 'no-port');
  assert.equal(result.failure.firstPort, 4173);
  assert.equal(result.failure.lastPort, 4193);
  assert.equal(state.startCalls.length, 0);
});

test('a status or hint callback that throws does not stop the start', async () => {
  const { deps } = harness();
  deps.setStatus = () => {
    throw new Error('window gone');
  };
  deps.setHint = () => {
    throw new Error('window gone');
  };
  const result = await runStartup(deps);
  assert.equal(result.ok, true);
});

test('the start sequence reads no files', () => {
  // D4: startup.js and everything it imports from core take no file-system
  // module; the folder is read only by the child.
  const seen = new Set();
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = fs.readFileSync(file, 'utf8');
    const specifiers = [
      ...source.matchAll(/^\s*import\s[^'"]*?from\s+['"]([^'"]+)['"]/gm),
      ...source.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm),
      ...source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g),
    ].map((m) => m[1]);
    for (const specifier of specifiers) {
      assert.ok(
        !/^(node:)?fs(\/promises)?$/.test(specifier),
        `${path.basename(file)} imports ${specifier}`,
      );
      if (specifier.startsWith('.')) {
        visit(path.resolve(path.dirname(file), specifier));
      }
    }
  };
  visit(path.join(CORE, 'startup.js'));
  assert.ok(seen.size >= 3, [...seen].join(', '));
});
