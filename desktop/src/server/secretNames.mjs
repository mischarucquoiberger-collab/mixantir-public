// The rule for secret-like names (D27). No imports: the server child imports
// this file, and the main process loads it by its real path (D2, T03).

const EXACT = new Set(['key', 'sig', 'auth']);
const HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
]);
const ENDINGS = [
  'apikey',
  'token',
  'secret',
  'certificate',
  'password',
  'passwd',
  'accesscode',
  'signature',
  'client_id',
  'clientid',
];

/**
 * Whether a variable, parameter or header name looks like it carries a
 * secret, ignoring case.
 * @param {string} name
 * @returns {boolean}
 */
export function isSecretName(name) {
  if (typeof name !== 'string' || name === '') return false;
  const lower = name.toLowerCase();
  if (EXACT.has(lower) || HEADERS.has(lower)) return true;
  if (lower.endsWith('key')) {
    const before = lower.charAt(lower.length - 4);
    if (before === '' || !/[a-z]/.test(before)) return true;
  }
  return ENDINGS.some((ending) => lower.endsWith(ending));
}
