// Exact-value masking of everything the server child prints (D27). The child
// reads its own environment at write time, after the project has loaded
// `.env` and after any key saved in Provider Settings, so the main process
// never receives a key value.
import { StringDecoder } from 'node:string_decoder';
import { isSecretName } from './secretNames.mjs';

const WITHHELD = '[desktop-server] one line withheld (mask error)\n';

/**
 * The trimmed values of every secret-like variable that are at least
 * `minLength` characters long, longest first, without duplicates.
 * @param {Record<string, string|undefined>} env
 * @param {{ minLength?: number }} [options]
 * @returns {string[]}
 */
export function collectSecretValues(env, { minLength = 8 } = {}) {
  const values = new Set();
  for (const name of Object.keys(env ?? {})) {
    if (!isSecretName(name)) continue;
    const raw = env[name];
    if (typeof raw !== 'string') continue;
    const value = raw.trim();
    if (value.length >= minLength) values.add(value);
  }
  return [...values].sort(
    (a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0),
  );
}

/**
 * Replaces every occurrence of each value with `***`.
 * @param {string} text
 * @param {string[]} values longest first
 * @returns {string}
 */
export function maskValues(text, values) {
  let out = String(text);
  for (const value of values) {
    if (value) out = out.split(value).join('***');
  }
  return out;
}

/**
 * Masks the message and stack of an error, and its own string fields, in
 * place, so that what Node prints for an uncaught error or an unhandled
 * rejection carries no current secret value. It never throws.
 * @param {unknown} error
 * @param {(text: string) => string} mask
 */
export function maskErrorInPlace(error, mask) {
  if (error === null || typeof error !== 'object') return;
  try {
    for (const name of new Set(['stack', 'message', ...Object.keys(error)])) {
      try {
        const value = error[name];
        if (typeof value !== 'string') continue;
        const masked = mask(value);
        if (masked !== value) error[name] = masked;
      } catch {
        // a read-only or odd field: leave it
      }
    }
  } catch {
    // never let the mask change how the error ends the process
  }
}

/**
 * Wraps `write` on each stream so that no current secret value leaves the
 * process. The list of values is rebuilt when it is older than `refreshMs`.
 * @param {{ streams?: Array<{ write: Function }>, env?: object, refreshMs?: number }} [options]
 * @returns {{ mask(text: string): string, uninstall(): void }}
 */
export function installOutputMask({
  streams = [process.stdout, process.stderr],
  env = process.env,
  refreshMs = 1000,
} = {}) {
  let values = null;
  let builtAt = 0;
  const current = () => {
    const now = Date.now();
    if (values === null || now - builtAt >= refreshMs) {
      values = collectSecretValues(env);
      builtAt = now;
    }
    return values;
  };
  const mask = (text) => maskValues(text, current());

  const restores = [];
  for (const stream of streams) {
    if (!stream || typeof stream.write !== 'function') continue;
    const hadOwn = Object.hasOwn(stream, 'write');
    const ownWrite = hadOwn ? stream.write : undefined;
    const original = stream.write;
    const decoder = new StringDecoder('utf8');
    const wrapper = function maskedWrite(chunk, ...rest) {
      let text;
      try {
        if (typeof chunk === 'string') {
          const encoding = typeof rest[0] === 'string' ? rest[0] : null;
          if (
            encoding &&
            !/^utf-?8$/i.test(encoding) &&
            Buffer.isEncoding(encoding)
          ) {
            text = Buffer.from(chunk, encoding).toString('utf8');
            rest[0] = 'utf8';
          } else {
            text = chunk;
          }
        } else {
          if (chunk instanceof Uint8Array) {
            text = decoder.write(
              Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength),
            );
          } else {
            text = String(chunk);
          }
          // The bytes were decoded as UTF-8; an encoding argument given for
          // them (Node ignores it for a Buffer) must not re-encode the text.
          if (typeof rest[0] === 'string') rest[0] = 'utf8';
        }
        text = mask(text);
      } catch {
        return original.call(
          stream,
          WITHHELD,
          ...rest.filter((arg) => typeof arg === 'function'),
        );
      }
      return original.call(stream, text, ...rest);
    };
    stream.write = wrapper;
    restores.push(() => {
      if (stream.write !== wrapper) return;
      if (hadOwn) stream.write = ownWrite;
      else delete stream.write;
    });
  }

  return {
    mask,
    uninstall() {
      while (restores.length > 0) restores.pop()();
    },
  };
}
