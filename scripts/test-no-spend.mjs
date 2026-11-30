// Tests that cannot spend. scripts/run-unit-tests.mjs loads this module first
// in every unit-test process (an --import beside build/registerVue.js) and
// sets MIXANTIR_NO_SPEND=1. While it is 1, globalThis.fetch refuses any
// request to a paid vendor's host (OpenAI, ElevenLabs, Google's Gemini API,
// and every host whose name ends in one of theirs) with an error that names
// the host and, when it can, the test file. Every other request passes to the
// real fetch untouched: tests use stand-ins on 127.0.0.1 and injected fake
// fetches. This guards fetch only; a module that opens node:http or
// node:https to a vendor itself is not stopped here.

export const PAID_HOSTS = Object.freeze([
  'api.openai.com',
  'api.elevenlabs.io',
  'generativelanguage.googleapis.com',
]);

/** Whether a host name is a paid vendor's (its own name or one ending in it). */
export function paidHost(hostname) {
  const host = String(hostname ?? '')
    .toLowerCase()
    .replace(/\.$/, '');
  return PAID_HOSTS.some((name) => host.endsWith(name));
}

/** The host a fetch argument names: a string, a URL or a Request. */
function hostOf(input) {
  try {
    const href =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : typeof input?.url === 'string'
            ? input.url
            : String(input);
    return new URL(href).hostname;
  } catch {
    return '';
  }
}

/** The test file this process runs, when its arguments name one. */
function testFile(argv) {
  return argv.find((arg) => /\.test\.m?js$/.test(String(arg))) ?? null;
}

/**
 * Wrap `target.fetch` with the guard (once). Answers whether it was put in
 * place: only when `env.MIXANTIR_NO_SPEND` is exactly "1".
 * @param {{ env?: Record<string, string|undefined>, target?: object, argv?: string[] }} [options]
 */
export function installNoSpendGuard({
  env = process.env,
  target = globalThis,
  argv = process.argv,
} = {}) {
  if (env.MIXANTIR_NO_SPEND !== '1') return false;
  const real = target.fetch;
  if (typeof real !== 'function' || real.noSpendGuard) return false;
  const guarded = function fetch(input, init) {
    const host = hostOf(input);
    if (paidHost(host)) {
      const file = testFile(argv);
      return Promise.reject(
        new Error(
          `MIXANTIR_NO_SPEND: a test tried to reach the paid host ${host}${file ? ` (in ${file})` : ''}; use a local stand-in or an injected fake fetch`,
        ),
      );
    }
    return real.call(this, input, init);
  };
  guarded.noSpendGuard = true;
  target.fetch = guarded;
  return true;
}

installNoSpendGuard();
