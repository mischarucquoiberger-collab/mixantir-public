// Candidate ports, "is it free", and the choice between attaching to a
// server, starting one, or trying the next port (D8, T07).
import nodeNet from 'node:net';

const MAX_PORT = 65535;

/**
 * The ports to try, in order: the preferred one, then the next `extra`.
 * @param {number} preferred
 * @param {number} [extra]
 * @returns {number[]}
 */
export function candidatePorts(preferred, extra = 20) {
  const ports = [];
  if (!Number.isInteger(preferred) || preferred < 1) return ports;
  for (
    let port = preferred;
    port <= preferred + extra && port <= MAX_PORT;
    port += 1
  ) {
    ports.push(port);
  }
  return ports;
}

/** 'free' | 'in-use' | 'unusable' for one host. */
function tryListen(net, port, host) {
  return new Promise((resolve) => {
    let server;
    try {
      server = net.createServer();
    } catch {
      resolve('unusable');
      return;
    }
    server.once('error', (error) => {
      const code = error?.code;
      if (code === 'EADDRNOTAVAIL' || code === 'EAFNOSUPPORT') resolve('free');
      else if (code === 'EADDRINUSE') resolve('in-use');
      else resolve('unusable');
    });
    try {
      server.listen({ port, host, exclusive: true }, () => {
        server.close(() => resolve('free'));
      });
    } catch {
      resolve('unusable');
    }
  });
}

/**
 * Whether a connection to host:port is accepted within `timeoutMs`. Any
 * failure, a hang, or a `net` without `connect` counts as "no".
 */
function tryConnect(net, port, host, timeoutMs) {
  return new Promise((resolve) => {
    let socket = null;
    let done = false;
    let timer = null;
    const finish = (connected) => {
      if (done) return;
      done = true;
      if (timer !== null) clearTimeout(timer);
      try {
        socket?.destroy();
      } catch {
        // Nothing left to close.
      }
      resolve(connected);
    };
    if (typeof net.connect !== 'function') {
      resolve(false);
      return;
    }
    timer = setTimeout(() => finish(false), timeoutMs);
    try {
      socket = net.connect({ port, host });
      socket.once('connect', () => finish(true));
      socket.once('error', () => finish(false));
    } catch {
      finish(false);
    }
  });
}

/**
 * Whether nothing listens on `port` on any of `hosts`. Both loopback
 * families are tried: the server binds IPv4 only, while `localhost` also
 * resolves to ::1, so a program on [::1]:port could otherwise be shown.
 * A listen alone misses a program on the wildcard address (0.0.0.0 or ::):
 * macOS lets a loopback bind sit beside it. So each host is also asked for
 * a connection; one that is accepted means the port is taken. Nothing binds
 * the wildcard address here, which could raise the macOS firewall prompt.
 * @param {number} port
 * @param {{ hosts?: string[], net?: typeof nodeNet, connectTimeoutMs?: number }} [options]
 * @returns {Promise<boolean>}
 */
export async function isPortFree(
  port,
  { hosts = ['127.0.0.1', '::1'], net = nodeNet, connectTimeoutMs = 300 } = {},
) {
  for (const host of hosts) {
    const result = await tryListen(net, port, host);
    if (result !== 'free') return false;
  }
  const connected = await Promise.all(
    hosts.map((host) => tryConnect(net, port, host, connectTimeoutMs)),
  );
  return !connected.includes(true);
}

/**
 * Chooses the port (D8): attach to this folder's server, start on a free
 * port, or move on. A bound port that only times out is asked `retries`
 * more times with a longer limit before it counts as taken. Before it starts
 * on a free port, the later candidates that are taken are asked once each:
 * if one of them is this folder's server (say `npm run dev` moved to 4174
 * while the app held 4173), the app attaches to it instead of polling every
 * provider a second time (R16), and `freePort` says which port was free.
 * @param {{
 *   preferred: number,
 *   probe: (port: number, options?: { timeoutMs: number }) => Promise<{ kind: string, reason?: string, version?: string }>,
 *   isFree: (port: number) => Promise<boolean>,
 *   extra?: number, retries?: number, retryTimeoutMs?: number,
 * }} options
 * @returns {Promise<{ action: 'attach'|'start', port: number, version?: string, freePort?: number, skipped: Array<{ port: number, reason: 'in-use'|'other-gev' }> }
 *   | { action: 'none', skipped: Array<{ port: number, reason: 'in-use'|'other-gev' }> }>}
 */
export async function planPort({
  preferred,
  probe,
  isFree,
  extra = 20,
  retries = 2,
  retryTimeoutMs = 3000,
}) {
  const skipped = [];
  const ask = async (port, options) => {
    try {
      const answer =
        options === undefined ? await probe(port) : await probe(port, options);
      return answer && typeof answer === 'object'
        ? answer
        : { kind: 'unreachable', reason: 'error' };
    } catch {
      return { kind: 'unreachable', reason: 'error' };
    }
  };
  const free = async (port) => {
    try {
      return (await isFree(port)) === true;
    } catch {
      return false;
    }
  };

  const candidates = candidatePorts(preferred, extra);
  // This folder's server on a candidate after `port`, or null. Only taken
  // ports are asked, all at once, each with the normal limit.
  const sameRootAfter = async (port) => {
    const later = candidates.filter((candidate) => candidate > port);
    const taken = [];
    for (const candidate of later) {
      if (!(await free(candidate))) taken.push(candidate);
    }
    const answers = await Promise.all(taken.map((candidate) => ask(candidate)));
    const index = answers.findIndex(
      (answer) => answer.kind === 'gev-same-root',
    );
    if (index === -1) return null;
    return { port: taken[index], version: answers[index].version };
  };

  for (const port of candidates) {
    let answer = await ask(port);
    let retried = 0;
    for (;;) {
      if (answer.kind === 'gev-same-root') {
        return { action: 'attach', port, version: answer.version, skipped };
      }
      if (answer.kind === 'gev-other-root') {
        skipped.push({ port, reason: 'other-gev' });
        break;
      }
      if (answer.kind === 'not-gev') {
        skipped.push({ port, reason: 'in-use' });
        break;
      }
      // Unreachable: nothing answered over HTTP.
      if (await free(port)) {
        const found = await sameRootAfter(port);
        if (found) {
          return {
            action: 'attach',
            port: found.port,
            version: found.version,
            skipped,
            freePort: port,
          };
        }
        return { action: 'start', port, skipped };
      }
      if (answer.reason === 'timeout' && retried < retries) {
        retried += 1;
        answer = await ask(port, { timeoutMs: retryTimeoutMs });
        continue;
      }
      skipped.push({ port, reason: 'in-use' });
      break;
    }
  }
  return { action: 'none', skipped };
}
