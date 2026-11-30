// The page's `window.prompt()` request (D12): what it may contain, and who
// may send it.

const MAX_LENGTH = 2000;

function toText(value) {
  if (value === undefined) return '';
  let text;
  try {
    text = String(value);
  } catch {
    return '';
  }
  if (text.length <= MAX_LENGTH) return text;
  let cut = MAX_LENGTH;
  // Never leave half of a surrogate pair at the end.
  const last = text.charCodeAt(cut - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  return text.slice(0, cut);
}

/**
 * The message and default value of a prompt request, as text, each cut to
 * 2000 characters. As in a browser, an absent value is '' and any other
 * value is turned into text. Never throws.
 * @param {unknown} payload
 * @returns {{ message: string, defaultValue: string }}
 */
export function normalizePromptRequest(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { message: '', defaultValue: '' };
  }
  return {
    message: toText(payload.message),
    defaultValue: toText(payload.defaultValue),
  };
}

/**
 * True only for the main frame of a document on the app's own origin.
 * @param {{ frameUrl?: string, isMainFrame?: boolean }} sender
 * @param {string} appOrigin
 * @returns {boolean}
 */
export function isTrustedPromptSender(sender, appOrigin) {
  if (!sender || typeof sender !== 'object' || sender.isMainFrame !== true)
    return false;
  if (typeof sender.frameUrl !== 'string' || typeof appOrigin !== 'string')
    return false;
  try {
    const origin = new URL(sender.frameUrl).origin;
    return origin !== 'null' && origin === new URL(appOrigin).origin;
  } catch {
    return false;
  }
}
