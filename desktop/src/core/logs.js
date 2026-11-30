// Log files, ANSI stripping, the name-based secret mask, line splitting and
// an in-memory tail (D21, D27). The rule for secret-like names is injected:
// it lives in src/server/secretNames.mjs and core never imports from server.
import nodeFs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

// CSI sequences (colours, cursor moves) and OSC sequences (titles, links).
const ANSI_PATTERN =
  // eslint-disable-next-line no-control-regex
  /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;

/**
 * Removes terminal colour and control sequences.
 * @param {string} text
 * @returns {string}
 */
export function stripAnsi(text) {
  return String(text).replace(ANSI_PATTERN, '');
}

// Every name group starts where no name character stands before it. Without
// that, a long unbroken run of name characters is tried from each position
// in turn, which takes quadratic time (a 50,000-character token took 5 s).
const HEADER_PATTERN = /(?<![A-Za-z0-9_-])([A-Za-z0-9_-]+):[ \t]+/g;
const QUOTED_PAIR_PATTERN =
  /(["']?)(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]+)\1(\s*:\s*)(["'])((?:\\.|(?!\4)[^\\])*)\4/g;
// The value is either a quoted string (masked up to its closing quote) or a
// bare run up to the next &, whitespace or quote, after a quote that is
// never closed.
const ASSIGNMENT_PATTERN =
  /(?<![A-Za-z0-9_.-])([A-Za-z0-9_.-]+)=(?:(["'])((?:\\.|(?!\2)[^\\])*)\2|(["']?)([^&\s"']*))/g;
const BEARER_PATTERN = /\b(Bearer)(\s+)[^\s"']+/gi;

/**
 * Returns a function that masks secret-looking values in a line of text, by
 * the name that stands next to them (D27, T03): header form, quoted pairs,
 * `name=value` assignments and `Bearer` tokens, in that order.
 * @param {(name: string) => boolean} isSecretName
 * @returns {(line: string) => string}
 */
export function createRedactor(isSecretName) {
  if (typeof isSecretName !== 'function') {
    throw new TypeError('createRedactor needs a function that names secrets');
  }
  // A rule that fails counts the name as secret: masking too much is safe.
  const secret = (name) => {
    try {
      return Boolean(isSecretName(name));
    } catch {
      return true;
    }
  };

  const redactLine = (input) => {
    let line = input;

    // 1. Header form: everything after a secret-like `name:` is masked.
    for (const match of line.matchAll(HEADER_PATTERN)) {
      if (secret(match[1])) {
        line = `${line.slice(0, match.index + match[1].length + 1)} ***`;
        break;
      }
    }

    // 2. Quoted pair: "name": "value" or name: 'value'.
    line = line.replace(
      QUOTED_PAIR_PATTERN,
      (whole, quote, name, colon, valueQuote) =>
        secret(name)
          ? `${quote}${name}${quote}${colon}${valueQuote}***${valueQuote}`
          : whole,
    );

    // 3. Assignment: name=value, the value ending at &, whitespace or a quote,
    // or name="value" / name='value', masked up to the matching quote.
    line = line.replace(
      ASSIGNMENT_PATTERN,
      (whole, name, quote, quoted, open, bare) => {
        if (quote !== undefined) {
          return quoted !== '' && secret(name)
            ? `${name}=${quote}***${quote}`
            : whole;
        }
        return bare !== '' && secret(name) ? `${name}=${open}***` : whole;
      },
    );

    // 4. A Bearer token anywhere else.
    line = line.replace(BEARER_PATTERN, '$1$2***');
    return line;
  };

  return (text) =>
    String(text ?? '')
      .split('\n')
      .map(redactLine)
      .join('\n');
}

export const MAX_LINE_LENGTH = 64 * 1024;

/** Cuts `text` into pieces of at most `max` characters, never inside a surrogate pair. */
function cut(text, max) {
  const pieces = [];
  let rest = text;
  while (rest.length > max) {
    let end = max;
    const code = rest.charCodeAt(end - 1);
    if (end > 1 && code >= 0xd800 && code <= 0xdbff) end -= 1;
    pieces.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  return { pieces, rest };
}

/**
 * Splits a stream of chunks into whole lines. A trailing carriage return is
 * dropped; multi-byte characters split across buffers are joined. A line
 * longer than `maxLineLength` characters is delivered in pieces of that
 * length, so output that never ends a line cannot grow without limit.
 * @param {{ maxLineLength?: number }} [options]
 * @returns {{ feed(chunk: string|Buffer|Uint8Array): string[], flush(): string[] }}
 */
export function createLineSplitter({ maxLineLength = MAX_LINE_LENGTH } = {}) {
  const max =
    Number.isInteger(maxLineLength) && maxLineLength > 1
      ? maxLineLength
      : MAX_LINE_LENGTH;
  const decoder = new StringDecoder('utf8');
  let pending = '';
  const take = (text) => {
    pending += text;
    const parts = pending.split('\n');
    pending = parts.pop();
    const lines = [];
    for (const part of parts) {
      const whole = part.endsWith('\r') ? part.slice(0, -1) : part;
      const { pieces, rest } = cut(whole, max);
      lines.push(...pieces, rest);
    }
    const { pieces, rest } = cut(pending, max);
    lines.push(...pieces);
    pending = rest;
    return lines;
  };
  return {
    feed(chunk) {
      if (typeof chunk === 'string') return take(chunk);
      return take(decoder.write(Buffer.from(chunk)));
    },
    flush() {
      const rest = pending + decoder.end();
      pending = '';
      if (rest === '') return [];
      return [rest.endsWith('\r') ? rest.slice(0, -1) : rest];
    },
  };
}

/** The longest line the server log window shows (T16). */
export const VIEW_LINE_LENGTH = 2000;

/**
 * The lines the server log window shows: each cut to `max` characters, with
 * ` …` where it was cut. The full lines stay in server.log. The lines are
 * already cleaned (D27); cutting cannot bring a value back.
 * @param {unknown} lines
 * @param {number} [max]
 * @returns {string[]}
 */
export function clipLinesForView(lines, max = VIEW_LINE_LENGTH) {
  if (!Array.isArray(lines)) return [];
  return lines.map((line) => {
    const text = String(line);
    if (text.length <= max) return text;
    const { pieces } = cut(text, max);
    return `${pieces[0]} …`;
  });
}

/**
 * Keeps the newest `max` lines in memory.
 * @param {number} [max]
 * @returns {{ push(line: string): void, lines(n?: number): string[] }}
 */
export function createTail(max = 200) {
  const buffer = [];
  return {
    push(line) {
      buffer.push(String(line));
      if (buffer.length > max) buffer.splice(0, buffer.length - max);
    },
    lines(n = max) {
      if (n <= 0) return [];
      return buffer.slice(-n);
    },
  };
}

/**
 * A log file that starts fresh each session and rotates by size, keeping
 * `keep` older files (`name.1.log` is the previous one). Writes are
 * synchronous appends, and a failed write never throws.
 * @param {{ file: string, maxBytes?: number, keep?: number, now?: () => Date, fs?: typeof nodeFs }} options
 * @returns {{ write(text: string): void, path: string, close(): void }}
 */
export function createRotatingLog({
  file,
  maxBytes = 5 * 1024 * 1024,
  keep = 5,
  now = () => new Date(),
  fs = nodeFs,
}) {
  const { dir, name, ext } = path.parse(file);
  const rotated = (n) => path.join(dir, `${name}.${n}${ext}`);
  let size = 0;
  let closed = false;

  const rotate = () => {
    try {
      fs.rmSync(rotated(keep), { force: true });
    } catch {
      // best effort
    }
    for (let n = keep - 1; n >= 1; n -= 1) {
      try {
        if (fs.existsSync(rotated(n)))
          fs.renameSync(rotated(n), rotated(n + 1));
      } catch {
        // best effort
      }
    }
    try {
      if (keep >= 1) fs.renameSync(file, rotated(1));
      else fs.rmSync(file, { force: true });
    } catch {
      // best effort
    }
    size = 0;
  };

  try {
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(file) && fs.statSync(file).size > 0) rotate();
    size = fs.existsSync(file) ? fs.statSync(file).size : 0;
  } catch {
    size = 0;
  }

  const writeLine = (text) => {
    const line = `${now().toISOString()} ${text}\n`;
    const bytes = Buffer.byteLength(line);
    if (size > 0 && size + bytes > maxBytes) rotate();
    try {
      fs.appendFileSync(file, line);
      size += bytes;
    } catch {
      // A log that cannot be written must never stop the app.
    }
  };

  return {
    path: file,
    write(text) {
      if (closed) return;
      const parts = String(text ?? '').split(/\r?\n/);
      if (parts.length > 1 && parts[parts.length - 1] === '') parts.pop();
      for (const part of parts) writeLine(part);
    },
    close() {
      closed = true;
    },
  };
}
