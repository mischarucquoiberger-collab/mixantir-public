// "Is it Mixantir?": two GET requests, never /api/cctv/* (D7, T07).
//
// (1) /api/setup/status must be 200 JSON with an array `keys` and a string
// `store`. (2) /@fs<project>/package.json must be 200 JSON named
// `gods-eye-view`: it proves the server serves this very folder.

const PROJECT_PACKAGE_NAME = 'gods-eye-view';

/**
 * Whether a folder path can be asked for through Vite's /@fs route (F26):
 * a path containing `#`, `?` or `:` cannot.
 * @param {string|null|undefined} projectRoot
 * @returns {boolean}
 */
export function isProbeablePath(projectRoot) {
  return (
    typeof projectRoot === 'string' &&
    projectRoot !== '' &&
    !/[#?:]/.test(projectRoot)
  );
}

/**
 * The address of the project's package.json through Vite's /@fs route. It
 * uses encodeURI because that is what the route itself applies (F26).
 * @param {string} origin e.g. `http://localhost:4173`
 * @param {string} projectRoot an absolute folder path
 * @returns {string}
 */
export function projectFsUrl(origin, projectRoot) {
  return `${origin}/@fs${encodeURI(projectRoot)}/package.json`;
}

/** Every `code` in an error, its causes and its aggregated errors. */
function errorCodes(error, seen = new Set()) {
  if (!error || typeof error !== 'object' || seen.has(error)) return [];
  seen.add(error);
  const codes = typeof error.code === 'string' ? [error.code] : [];
  codes.push(...errorCodes(error.cause, seen));
  if (Array.isArray(error.errors)) {
    for (const inner of error.errors) codes.push(...errorCodes(inner, seen));
  }
  return codes;
}

function failureReason(error, timeoutSignal) {
  if (timeoutSignal.aborted || error?.name === 'TimeoutError') return 'timeout';
  const codes = errorCodes(error);
  if (codes.includes('ECONNREFUSED')) return 'refused';
  if (
    codes.includes('UND_ERR_CONNECT_TIMEOUT') ||
    codes.includes('ETIMEDOUT')
  ) {
    return 'timeout';
  }
  return 'error';
}

/**
 * One GET with a single time limit for headers and body together, reading
 * at most `maxBytes` of the body (and only when `wantBody` says so).
 * @returns {Promise<{ ok: true, status: number, contentType: string, text: string|null }
 *   | { ok: false, reason: 'refused'|'timeout'|'error'|'too-large' }>}
 */
async function request(
  url,
  { fetchImpl, timeoutMs, maxBytes, headers, wantBody },
) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const controller = new AbortController();
  const signal = AbortSignal.any([timeoutSignal, controller.signal]);
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal,
    });
    const status = response.status;
    const contentType = String(response.headers?.get?.('content-type') ?? '');
    if (!wantBody({ status, contentType }) || !response.body) {
      return { ok: true, status, contentType, text: null };
    }
    const reader = response.body.getReader();
    const chunks = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes) {
        controller.abort();
        reader.cancel().catch(() => {});
        return { ok: false, reason: 'too-large' };
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return {
      ok: true,
      status,
      contentType,
      text: new TextDecoder('utf-8').decode(bytes),
    };
  } catch (error) {
    return { ok: false, reason: failureReason(error, timeoutSignal) };
  } finally {
    // Releases a connection whose body was not read to the end.
    controller.abort();
  }
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Asks the server on `port` whether it is this app's dev server, and whether
 * it serves `projectRoot`. Never throws.
 * @param {{ port: number, projectRoot?: string|null, fetchImpl?: typeof fetch, timeoutMs?: number, maxBytes?: number }} options
 * @returns {Promise<
 *   { kind: 'gev-same-root', store: string, version: string }
 * | { kind: 'gev-other-root', store: string }
 * | { kind: 'not-gev' }
 * | { kind: 'unreachable', reason: 'refused'|'timeout'|'error' }>}
 */
export async function probeServer({
  port,
  projectRoot = null,
  fetchImpl = globalThis.fetch,
  timeoutMs = 1500,
  maxBytes = 256 * 1024,
} = {}) {
  try {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return { kind: 'unreachable', reason: 'error' };
    }
    const origin = `http://localhost:${port}`;
    const common = { fetchImpl, timeoutMs, maxBytes };

    // Request 1: the setup status, no Origin header.
    const first = await request(`${origin}/api/setup/status`, {
      ...common,
      headers: { Accept: 'application/json' },
      wantBody: ({ status, contentType }) =>
        status === 200 && contentType.includes('application/json'),
    });
    if (!first.ok) {
      return first.reason === 'too-large'
        ? { kind: 'not-gev' }
        : { kind: 'unreachable', reason: first.reason };
    }
    if (first.text === null) return { kind: 'not-gev' };
    const status = parseJson(first.text);
    if (
      !status ||
      typeof status !== 'object' ||
      !Array.isArray(status.keys) ||
      typeof status.store !== 'string'
    ) {
      return { kind: 'not-gev' };
    }
    const store = status.store;

    // Request 2: this very folder's package.json.
    if (!isProbeablePath(projectRoot)) return { kind: 'gev-other-root', store };
    const second = await request(projectFsUrl(origin, projectRoot), {
      ...common,
      headers: undefined,
      wantBody: ({ status: code }) => code === 200,
    });
    if (second.ok && second.status === 200 && second.text !== null) {
      const pkg = parseJson(second.text);
      if (pkg && typeof pkg === 'object' && pkg.name === PROJECT_PACKAGE_NAME) {
        return {
          kind: 'gev-same-root',
          store,
          version: typeof pkg.version === 'string' ? pkg.version : '',
        };
      }
    }
    return { kind: 'gev-other-root', store };
  } catch {
    return { kind: 'unreachable', reason: 'error' };
  }
}
