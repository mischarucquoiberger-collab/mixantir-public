/** Only the wire format differs; the UI and action lifetime use one text loop. */
export const textProtocols = {
  gemini: {
    endpoint: '/api/gemini/chat',
    keyEnv: 'GEMINI_API_KEY',
    user: (text) => ({ role: 'user', parts: [{ text }] }),
    note: (text) => ({ role: 'model', parts: [{ text }] }),
    isUser: (item) =>
      item.role === 'user' &&
      item.parts.some((part) => typeof part.text === 'string'),
    request: (contents) => ({ contents }),
    decode(data) {
      const content = data?.content;
      if (
        content?.role !== 'model' ||
        !Array.isArray(content.parts) ||
        !content.parts.length ||
        content.parts.length > 32
      )
        throw Error('Invalid response');
      return {
        content,
        text: content.parts
          .filter((part) => typeof part.text === 'string' && !part.thought)
          .map((part) => part.text)
          .join(''),
        calls: content.parts
          .filter((part) => part.functionCall)
          .map((part) => part.functionCall),
        finished: data.finishReason === 'STOP',
      };
    },
    results: (pairs) => [
      {
        role: 'user',
        parts: pairs.map(({ call, result }) => ({
          functionResponse: {
            name: call.name,
            ...(call.id ? { id: call.id } : {}),
            response: result,
          },
        })),
      },
    ],
    compactResult: (item, maxBytes) =>
      item.role === 'user' && item.parts.some((part) => part.functionResponse)
        ? {
            ...item,
            parts: item.parts.map((part) =>
              part.functionResponse
                ? {
                    ...part,
                    functionResponse: {
                      ...part.functionResponse,
                      response: boundedToolResult(
                        part.functionResponse.response,
                        maxBytes,
                      ),
                    },
                  }
                : part,
            ),
          }
        : item,
  },
  openai: {
    endpoint: '/api/openai/chat',
    keyEnv: 'OPENAI_API_KEY',
    user: (content) => ({ role: 'user', content }),
    note: (content) => ({ role: 'assistant', content }),
    isUser: (item) => item.role === 'user',
    request: (messages) => ({ messages }),
    decode(data) {
      const content = data?.content;
      if (
        content?.role !== 'assistant' ||
        (content.content != null && typeof content.content !== 'string') ||
        (content.tool_calls !== undefined && !Array.isArray(content.tool_calls))
      )
        throw Error('Invalid response');
      return {
        content,
        text: content.content || '',
        calls: (content.tool_calls || []).map((call) => {
          let args;
          try {
            args = JSON.parse(call.function.arguments);
          } catch {
            /* Server supplies the paired validation error. */
          }
          return { id: call.id, name: call.function.name, args };
        }),
        finished: data.finishReason === 'stop',
      };
    },
    results: (pairs) =>
      pairs.map(({ call, result }) => ({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(result),
      })),
    compactResult(item, maxBytes) {
      if (item.role !== 'tool') return item;
      let result;
      try {
        result = JSON.parse(item.content);
      } catch {
        result = { ok: false, error: 'Tool result could not be read' };
      }
      return {
        ...item,
        content: JSON.stringify(boundedToolResult(result, maxBytes)),
      };
    },
  },
};

/**
 * The server's voice key status: `POST` answers 200 `{ openai, gemini }`,
 * each false only when that provider's routes would refuse for a missing
 * key. It never carries a key.
 */
export const VOICE_KEY_STATUS_ENDPOINT = '/api/voice/status';
// The longest the status may delay a voice or chat request.
const KEY_STATUS_TIMEOUT_MS = 2000;

// Kept for the whole page: the providers a status answer said hold a key, and
// whether the status could not be read (then every request goes on as it
// would without it). A keyless answer is not kept, so a key added later is
// found by the next request.
let keyedProviders = new Set();
let keyStatusUnusable = false;
let keyStatusPending = null;

/** Forget the page's voice key status (tests only). */
export function _resetVoiceKeyStatusForTest() {
  keyedProviders = new Set();
  keyStatusUnusable = false;
  keyStatusPending = null;
}

/** The status answer, or null when it failed, was unreadable or took 2 s. */
function readVoiceKeyStatus(fetchImpl) {
  const abort = new AbortController();
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => {
      abort.abort();
      resolve(null);
    }, KEY_STATUS_TIMEOUT_MS);
  });
  const answer = (async () => {
    try {
      const response = await fetchImpl(VOICE_KEY_STATUS_ENDPOINT, {
        method: 'POST',
        cache: 'no-store',
        redirect: 'error',
        signal: abort.signal,
      });
      if (response?.status !== 200) {
        void response?.body?.cancel?.()?.catch?.(() => {});
        return null;
      }
      const data = await response.json();
      return data && typeof data === 'object' && !Array.isArray(data)
        ? data
        : null;
    } catch {
      return null;
    }
  })();
  return Promise.race([answer, deadline]).finally(() => clearTimeout(timer));
}

/** True only when this page's status answer says `provider` has no key. */
async function voiceKeyMissing(provider, fetchImpl) {
  if (keyStatusUnusable || keyedProviders.has(provider)) return false;
  keyStatusPending ??= readVoiceKeyStatus(fetchImpl).finally(() => {
    keyStatusPending = null;
  });
  const status = await keyStatusPending;
  if (!status) {
    keyStatusUnusable = true;
    return false;
  }
  for (const name of Object.keys(textProtocols))
    if (status[name] === true) keyedProviders.add(name);
  return status[provider] === false;
}

/**
 * Wrap the fetch of one provider's key-bearing route. Until the page knows
 * the server holds that provider's key, the status is asked first; when it
 * says the key is missing, the route is not asked and its own refusal (503,
 * `API_KEY_MISSING`, `refusal` as the error text) is answered here, so a
 * keyless server adds no failed request to the console. Any other answer,
 * a failed status or one slower than 2 s sends the request as before.
 */
export function keyCheckedFetch(provider, fetchImpl, refusal) {
  return async (url, init = {}) => {
    const check = voiceKeyMissing(provider, fetchImpl);
    const signal = init.signal;
    const missing = await (signal
      ? new Promise((resolve, reject) => {
          const stop = () => reject(signal.reason);
          if (signal.aborted) return stop();
          signal.addEventListener('abort', stop, { once: true });
          check.then(resolve, reject).finally(() => {
            signal.removeEventListener('abort', stop);
          });
        })
      : check);
    if (!missing) return fetchImpl(url, init);
    signal?.throwIfAborted();
    return new Response(
      JSON.stringify({ error: refusal, code: 'API_KEY_MISSING' }),
      {
        status: 503,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      },
    );
  };
}

export const emptyTextUsage = () => ({
  requests: 0,
  reportedRequests: 0,
  unknownRequests: 0,
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0,
  reasoningTokens: 0,
  cachedInputTokens: 0,
});
export function addTextUsage(total, usage) {
  total.requests++;
  if (
    !usage ||
    !['inputTokens', 'outputTokens', 'totalTokens'].every(
      (key) => Number.isSafeInteger(usage[key]) && usage[key] >= 0,
    )
  ) {
    total.unknownRequests++;
    return;
  }
  total.reportedRequests++;
  for (const key of [
    'inputTokens',
    'outputTokens',
    'totalTokens',
    'reasoningTokens',
    'cachedInputTokens',
  ]) {
    if (Number.isSafeInteger(usage[key]) && usage[key] >= 0)
      total[key] += usage[key];
  }
}

const bytes = (value) => new TextEncoder().encode(JSON.stringify(value)).length;
// Adapted from Darren Dignam's GEV COMMAND (#976): reduce values, never cut JSON.
// Byte limits also cover multibyte strings; success/failure and the say line survive.
export function boundedToolResult(result, maxBytes = 12000) {
  let value;
  try {
    value = JSON.parse(JSON.stringify(result ?? { ok: false }));
  } catch {
    return { ok: false, error: 'Tool result could not be serialized' };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    value = { ok: false, value };
  if (bytes(value) <= maxBytes) return value;
  const essential = new Set([
    'ok',
    'action',
    'error',
    'say',
    'partial',
    'scopeLabel',
    'count',
    'reason',
    'responseGuidance',
  ]);
  value.truncated = true;
  for (const key of Object.keys(value)
    .filter((key) => !essential.has(key) && key !== 'truncated')
    .sort((a, b) => bytes(value[b]) - bytes(value[a]))) {
    value[key] = '[omitted oversized field]';
    if (bytes(value) <= maxBytes) return value;
  }
  // Preserve the action outcome while explicitly omitting oversized details.
  return {
    ok: value.ok === true,
    truncated: true,
    partial: true,
    error: 'Detailed tool result exceeded the response limit',
  };
}
