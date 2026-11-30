/** The longest a keyed server's status answer may delay the feed. */
const KEY_STATUS_TIMEOUT_MS = 3000;

/**
 * True once any status answer on this page said the server holds a key. It is
 * kept for the whole page, not per source, because some readers (spot
 * conditions) build a new source for every read. A keyless answer is never
 * kept, so a key added later is still found.
 */
let pageKnowsKey = false;

/** Forget the page's remembered status answer (tests only). */
export function _resetFirmsKeyStatusForTest() {
  pageKnowsKey = false;
}

/**
 * Construct the existing live-fire endpoint without making a request.
 * Until a status answer on this page has said the server holds a key, each
 * snapshot asks `/api/firms/status` first: a server that says it has none is
 * not asked for fires, so a keyless session adds no failed request to the
 * console. Any other status answer leaves the decision to the feed, as before.
 */
export function createFirmsSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  /** True only when the server's own status says it has no key. */
  async function serverSaysNoKey(signal) {
    try {
      const timeout = AbortSignal.timeout(KEY_STATUS_TIMEOUT_MS);
      const response = await fetchImpl('/api/firms/status', {
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        cache: 'no-store',
      });
      if (!response?.ok) {
        await response?.body?.cancel?.();
        return false;
      }
      const status = await response.json();
      if (status?.hasKey === true) pageKnowsKey = true;
      return status?.hasKey === false;
    } catch {
      return false;
    }
  }
  return {
    async getSnapshot({ signal } = {}) {
      if (!pageKnowsKey) {
        if (await serverSaysNoKey(signal)) return { keyRequired: true };
      }
      signal?.throwIfAborted();
      const response = await fetchImpl('/api/firms', {
        signal,
        cache: 'no-store',
      });
      let payload;
      try {
        payload = await response.json();
      } catch {
        /* status below remains authoritative */
      }
      signal?.throwIfAborted();
      if (!response.ok) {
        if (response.status === 503 && payload?.error === 'no_key')
          return { keyRequired: true };
        throw new Error(`FIRMS HTTP ${response.status}`);
      }
      if (!Array.isArray(payload?.fires))
        throw new Error('Malformed fire snapshot');
      return payload;
    },
  };
}
