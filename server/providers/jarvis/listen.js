import fsp from 'node:fs/promises';
import path from 'node:path';
import { readRequestBodyCapped } from '../common/request.js';
import { createVoiceBudget } from './budget.js';
import { jarvisEnabled } from './persona.js';
import { VoiceFailure, cleanApiKey, unbilled } from './voice.js';

// Hold to talk, the server's side (SPEC 26.4): POST /api/jarvis/listen takes
// the recorded take (at most 2 MB, the content type as the browser sent it,
// the page's own measure in X-Jarvis-Seconds, a hint only) and answers its
// words through
// OpenAI's transcription. Nothing is saved to disk: the audio lives in memory
// for one request. The key never reaches the page or a log, and a vendor's own
// error text is never passed on (a note below instead). The owner's guard, in
// the manner of budget.js: seconds per local day (JARVIS_LISTEN_DAILY_SECONDS)
// summed across servers in <dir>/budget.json, given back when the vendor
// refused, and takes per minute in memory. The seconds counted are measured
// from the take itself (see takeSeconds); budget.js counts whole units, so a
// take counts its measured seconds rounded up.
//
// Mounting it in the app (server/providers/jarvis.js): a route '/listen' that
// calls createListenRoute(listen) and, in '/status', the listening readiness
// beside the day's count, `listen: { ...listen.status(), budget: await
// listen.budget() }`; see createListenRoute below.

export const OPENAI_TRANSCRIBE_URL =
  'https://api.openai.com/v1/audio/transcriptions';
export const OPENAI_TRANSCRIBE_DEFAULT_MODEL = 'gpt-4o-mini-transcribe';
export const OPENAI_TRANSCRIBE_FALLBACK_MODEL = 'whisper-1';
export const MAX_LISTEN_BYTES = 2 * 1024 * 1024;
export const DEFAULT_DAILY_SECONDS = 1200;
export const LISTEN_PER_MINUTE = 12;
export const LISTEN_TIMEOUT_MS = 20_000;
const MAX_ERROR_BYTES = 16 * 1024;
const MAX_ANSWER_BYTES = 256 * 1024;
const KEY_COOLDOWN_MS = 60_000;
const MODEL_ID = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/;

/**
 * The audio types a take may be sent as, with the file name ending OpenAI
 * reads: Opus in WebM or Ogg, and PCM WAV. MP4 (audio/mp4, audio/m4a) is not
 * a type we take (415): a decoder may read an MP4 track as another codec than
 * the one we would measure, and one AAC sample can hold many frames.
 */
export const LISTEN_TYPES = Object.freeze({
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/wave': 'wav',
  'audio/x-wav': 'wav',
});
export const LISTEN_NOTES = Object.freeze({
  off: 'Jarvis is off',
  key: 'key rejected',
  unset: 'key not set',
  locked: 'OpenAI key locked',
  quota: 'quota used up',
  access: 'access denied',
  rate: 'vendor busy',
  service: 'vendor error',
  timeout: 'no answer',
  offline: 'no connection',
  audio: 'audio not readable',
  request: 'request refused',
  model: 'model not found',
  type: 'not audio',
  empty: 'no audio',
  large: 'audio too large',
  long: 'audio too long',
  unmeasured: 'audio cannot be measured',
  slow: 'audio did not arrive',
  limit: 'daily listening limit reached',
  minute: 'too many takes',
  busy: 'listening count not readable just now',
});
/** The note of a take refused because the day's count could not be used just now. */
export const LISTEN_BUSY_NOTE = LISTEN_NOTES.busy;
const STATUS_BY_CODE = Object.freeze({
  KEY_NOT_SET: 503,
  LIMIT: 429,
  BUSY: 503,
  RATE: 429,
  AUDIO: 400,
  UPSTREAM: 502,
});
const COOLS_DOWN = new Set(['key', 'quota']);

/**
 * JARVIS_LISTEN_DAILY_SECONDS as a whole number. Unset or unreadable takes
 * the default; 0 is a real ceiling (no listening), never "unlimited".
 * @param {string|number|undefined|null} raw
 */
export function resolveDailySeconds(raw) {
  const text = typeof raw === 'string' ? raw.trim() : raw;
  if (text === undefined || text === null || text === '')
    return DEFAULT_DAILY_SECONDS;
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) return DEFAULT_DAILY_SECONDS;
  return Math.floor(value);
}

/**
 * The type a take was sent with, without its parameters, and the file name
 * ending that goes with it; null when it is not an audio type we take.
 * @param {string|undefined} contentType
 * @returns {{type: string, ext: string}|null}
 */
export function listenType(contentType) {
  const type = String(contentType || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  const ext = LISTEN_TYPES[type];
  return ext ? { type, ext } : null;
}

// A take's length is MEASURED from its own packets before anything is sent:
// the header X-Jarvis-Seconds is only a hint and never changes the count.
// Accepted: Opus in WebM or Ogg (every packet fixes its length in its first
// byte, whatever the bitrate or timestamps say) and PCM WAV (a header that
// agrees with itself and every byte after its data chunk's header). The MP4
// container is refused whole, as a type (415): a decoder may read an MP4 track
// as another codec than the one we measured, and one AAC sample can hold many
// frames.
// A take that cannot be measured is REFUSED (AUDIO "audio cannot be
// measured", before any vendor call, nothing counted): no bound in bytes holds
// for it, since a single byte of Opus can be 20 ms of audio.
export const MAX_MEASURED_SECONDS = 31;
// Bounds for a hostile file: every walk below is a loop over the buffer that
// moves forward at each step, with at most this many steps or levels.
const MAX_STEPS = 1_000_000;

// Opus frame sizes by TOC config (RFC 6716 section 3.1), in tenths of a ms.
const OPUS_FRAME_TENTHS = [
  100, 200, 400, 600, 100, 200, 400, 600, 100, 200, 400, 600, 100, 200, 100,
  200, 25, 50, 100, 200, 25, 50, 100, 200, 25, 50, 100, 200, 25, 50, 100, 200,
];

/**
 * One Opus packet's length in tenths of a millisecond from its TOC byte (and
 * the frame count byte for code 3), or null when the packet is not valid
 * Opus (empty, no count byte, no frames, longer than 120 ms).
 * @param {Uint8Array} bytes
 * @param {number} start
 * @param {number} length
 * @returns {number|null}
 */
export function opusPacketTenths(bytes, start, length) {
  if (!(length >= 1) || start + length > bytes.length) return null;
  const toc = bytes[start];
  const code = toc & 3;
  let frames = code === 0 ? 1 : code === 3 ? 0 : 2;
  if (code === 3) {
    if (length < 2) return null;
    frames = bytes[start + 1] & 0x3f;
    if (frames === 0) return null;
  }
  const tenths = frames * OPUS_FRAME_TENTHS[toc >> 3];
  return tenths > 1200 ? null : tenths;
}

// EBML: an element id keeps its length marker, a size loses it.
function ebmlId(bytes, at) {
  const first = bytes[at];
  if (first === undefined) return null;
  const length =
    first >= 0x80
      ? 1
      : first >= 0x40
        ? 2
        : first >= 0x20
          ? 3
          : first >= 0x10
            ? 4
            : 0;
  if (!length || at + length > bytes.length) return null;
  let id = 0;
  for (let i = 0; i < length; i++) id = id * 256 + bytes[at + i];
  return { id, length };
}

function ebmlSize(bytes, at) {
  const first = bytes[at];
  if (first === undefined || first === 0) return null;
  let length = 1;
  while (!(first & (0x80 >> (length - 1)))) length++;
  if (at + length > bytes.length) return null;
  let value = first & (0xff >> length);
  let allOnes = value === 0xff >> length;
  for (let i = 1; i < length; i++) {
    value = value * 256 + bytes[at + i];
    if (bytes[at + i] !== 0xff) allOnes = false;
  }
  return { value: allOnes ? null : value, length };
}

// Masters whose children are walked in line (no recursion, so nesting depth
// costs nothing); every other element is skipped by its size.
const EBML_ENTER = new Set([
  0x18538067, // Segment
  0x1f43b675, // Cluster
  0xa0, // BlockGroup
  0x1654ae6b, // Tracks
  0xae, // TrackEntry
]);
const EBML_EBML = 0x1a45dfa3;
const EBML_BLOCKS = new Set([0xa3, 0xa1]); // SimpleBlock, Block

// The frames of one (Simple)Block as [start, length] pairs, or null.
function blockFrames(bytes, start, end) {
  const track = ebmlSize(bytes, start);
  if (!track || track.value === null) return null;
  let at = start + track.length + 2;
  if (at >= end) return null;
  const lacing = (bytes[at] >> 1) & 3;
  at += 1;
  if (lacing === 0) return { track: track.value, frames: [[at, end - at]] };
  if (lacing === 3 || at >= end) return null; // EBML lacing: not measured
  const count = bytes[at] + 1;
  at += 1;
  const sizes = [];
  if (lacing === 1) {
    for (let i = 0; i < count - 1; i++) {
      let size = 0;
      for (;;) {
        if (at >= end) return null;
        size += bytes[at];
        if (bytes[at++] !== 255) break;
      }
      sizes.push(size);
    }
    const used = sizes.reduce((sum, size) => sum + size, 0);
    if (at + used > end) return null;
    sizes.push(end - at - used);
  } else {
    if ((end - at) % count) return null;
    for (let i = 0; i < count; i++) sizes.push((end - at) / count);
  }
  const frames = [];
  for (const size of sizes) {
    frames.push([at, size]);
    at += size;
  }
  return { track: track.value, frames };
}

function webmSeconds(bytes) {
  let at = 0;
  let steps = 0;
  const tracks = new Map(); // number -> { audio, opus }
  let entry = null;
  const sums = new Map(); // track -> tenths, or null when one packet was not Opus
  if (ebmlId(bytes, 0)?.id !== EBML_EBML) return null;
  while (at < bytes.length) {
    if (++steps > MAX_STEPS) return null;
    const id = ebmlId(bytes, at);
    if (!id) return null;
    const size = ebmlSize(bytes, at + id.length);
    if (!size) return null;
    const body = at + id.length + size.length;
    if (EBML_ENTER.has(id.id)) {
      if (id.id === 0xae) entry = { number: null, audio: false, opus: false };
      else if (id.id !== 0x1654ae6b) entry = null;
      at = body;
      continue;
    }
    if (size.value === null || body + size.value > bytes.length) return null;
    const end = body + size.value;
    if (entry && id.id === 0xd7) {
      let number = 0;
      for (let i = body; i < end; i++) number = number * 256 + bytes[i];
      entry.number = number;
      tracks.set(number, entry);
    } else if (entry && id.id === 0x83) {
      entry.audio = size.value === 1 && bytes[body] === 2;
    } else if (entry && id.id === 0x86) {
      entry.opus =
        Buffer.from(bytes.subarray(body, end)).toString('latin1') === 'A_OPUS';
    } else if (EBML_BLOCKS.has(id.id)) {
      const block = blockFrames(bytes, body, end);
      if (!block) return null;
      let sum = sums.has(block.track) ? sums.get(block.track) : 0;
      for (const [start, length] of block.frames) {
        const tenths =
          sum === null ? null : opusPacketTenths(bytes, start, length);
        sum = tenths === null ? null : sum + tenths;
      }
      sums.set(block.track, sum);
    }
    at = end;
  }
  // Every audio track counts: one that is not Opus cannot be measured, and
  // of several Opus tracks the longest is what a decoder may play.
  const audio = [...tracks.values()].filter((track) => track.audio);
  if (!audio.length || audio.some((track) => !track.opus)) return null;
  let longest = null;
  for (const track of audio) {
    if (!sums.has(track.number)) continue;
    const tenths = sums.get(track.number);
    if (tenths === null) return null;
    longest = Math.max(longest ?? 0, tenths);
  }
  return longest === null ? null : longest / 10_000;
}

function oggSeconds(bytes) {
  let at = 0;
  let steps = 0;
  let serial = null;
  let headers = 0;
  let tenths = 0;
  let packet = null; // { length, first, second } of the packet being joined
  while (at < bytes.length) {
    if (++steps > MAX_STEPS) return null;
    if (
      at + 27 > bytes.length ||
      bytes[at] !== 0x4f ||
      bytes[at + 1] !== 0x67 ||
      bytes[at + 2] !== 0x67 ||
      bytes[at + 3] !== 0x53 ||
      bytes[at + 4] !== 0
    )
      return null;
    const pageSerial =
      bytes[at + 14] +
      bytes[at + 15] * 256 +
      bytes[at + 16] * 65536 +
      bytes[at + 17] * 2 ** 24;
    const count = bytes[at + 26];
    const table = at + 27;
    let data = table + count;
    if (data > bytes.length) return null;
    let total = 0;
    for (let i = 0; i < count; i++) total += bytes[table + i];
    if (data + total > bytes.length) return null;
    if (serial === null) serial = pageSerial;
    // A second logical stream (one more track) cannot be told apart from
    // the first by a decoder's choice: not measured.
    if (pageSerial !== serial) return null;
    for (let i = 0; i < count; i++) {
      const lace = bytes[table + i];
      if (!packet) packet = { length: 0, start: data };
      packet.length += lace;
      if (lace < 255) {
        // The packet's first bytes are at its start (a packet that spans
        // pages starts on an earlier page; its first bytes were kept).
        if (headers < 2) {
          const tag = Buffer.from(
            bytes.subarray(packet.start, packet.start + 8),
          ).toString('latin1');
          if (tag !== (headers === 0 ? 'OpusHead' : 'OpusTags')) return null;
          headers += 1;
        } else {
          const packetTenths = opusPacketTenths(
            bytes,
            packet.start,
            Math.min(packet.length, 2),
          );
          if (packetTenths === null) return null;
          tenths += packetTenths;
        }
        packet = null;
      }
      data += lace;
    }
    at = data;
  }
  if (packet || headers < 2) return null;
  return tenths / 10_000;
}

// A WAV's header must agree with itself before its length is believed: the
// bytes a frame takes (blockAlign) are channels x bits / 8, and the bytes a
// second takes (byteRate) are the rate x blockAlign, each in a range a
// recorder writes. A header that does not, or a format other than plain PCM,
// IEEE float or extensible with PCM inside, is not measured (and so is
// refused, as every unmeasured take is): a forged
// blockAlign would otherwise make 2 MB of 8 kHz audio count as a tenth of a
// second while a decoder hears two minutes.
const WAV_PCM_BITS = new Set([8, 16, 24, 32]);
const WAV_FLOAT_BITS = new Set([32, 64]);

/**
 * The format of a WAV fmt chunk when it is one we believe, else null.
 * @param {Uint8Array} bytes
 * @param {number} body the chunk's body
 * @param {number} size the chunk's size
 */
function wavFormat(bytes, body, size) {
  const le16 = (at) => bytes[at] + (bytes[at + 1] << 8);
  const le32 = (at) =>
    bytes[at] +
    (bytes[at + 1] << 8) +
    (bytes[at + 2] << 16) +
    bytes[at + 3] * 2 ** 24;
  if (size < 16 || body + 16 > bytes.length) return null;
  let code = le16(body);
  const channels = le16(body + 2);
  const rate = le32(body + 4);
  const byteRate = le32(body + 8);
  const align = le16(body + 12);
  const bits = le16(body + 14);
  if (code === 0xfffe) {
    // Extensible: the real format is the first two bytes of its sub-format.
    if (size < 40 || body + 40 > bytes.length) return null;
    code = le16(body + 24);
    if (code !== 1) return null;
  }
  if (code === 1 && !WAV_PCM_BITS.has(bits)) return null;
  if (code === 3 && !WAV_FLOAT_BITS.has(bits)) return null;
  if (code !== 1 && code !== 3) return null;
  if (channels < 1 || channels > 8) return null;
  if (rate < 8_000 || rate > 192_000) return null;
  if (align !== (channels * bits) / 8) return null;
  if (byteRate !== rate * align) return null;
  return { byteRate };
}

function wavSeconds(bytes) {
  const tag = (at) =>
    Buffer.from(bytes.subarray(at, at + 4)).toString('latin1');
  const le32 = (at) =>
    bytes[at] +
    (bytes[at + 1] << 8) +
    (bytes[at + 2] << 16) +
    bytes[at + 3] * 2 ** 24;
  if (bytes.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
  let at = 12;
  let format = null;
  let steps = 0;
  while (at + 8 <= bytes.length) {
    if (++steps > MAX_STEPS) return null;
    const id = tag(at);
    const size = le32(at + 4);
    const body = at + 8;
    if (id === 'fmt ') {
      // One format only: a second one could disagree with the first.
      if (format) return null;
      format = wavFormat(bytes, body, size);
      if (!format) return null;
    } else if (id === 'data') {
      if (!format) return null;
      // Every byte after the data chunk's header, to the end of the file:
      // its size field is not believed (a streaming recorder writes 0 there,
      // and a decoder that reads to the end plays them all); a chunk after
      // the data only costs a little over-count.
      return (bytes.length - body) / format.byteRate;
    }
    at = body + size + (size & 1);
  }
  return null;
}

/**
 * A take's real length in seconds, measured from its own packets, or null
 * when it cannot be measured (truncated, damaged, not this kind). Never
 * throws; every walk is linear in the buffer's size and bounded.
 * @param {Uint8Array} buffer
 * @param {'webm'|'ogg'|'wav'} kind
 * @returns {number|null}
 */
export function takeSeconds(buffer, kind) {
  try {
    const bytes = buffer instanceof Uint8Array ? buffer : null;
    if (!bytes?.length) return null;
    const seconds =
      kind === 'webm'
        ? webmSeconds(bytes)
        : kind === 'ogg'
          ? oggSeconds(bytes)
          : kind === 'wav'
            ? wavSeconds(bytes)
            : null;
    return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
  } catch {
    return null;
  }
}

/**
 * What a take counts: its measured seconds, to a tenth and at least 0.1;
 * `unmeasured` when it cannot be measured (then it is refused: no bound in
 * bytes holds for every kind, since one byte of Opus can be 20 ms of audio);
 * `tooLong` when the measure is more than MAX_MEASURED_SECONDS.
 * @param {Uint8Array} buffer
 * @param {string} kind
 * @returns {{seconds: number|null, measured: boolean, tooLong: boolean, unmeasured?: true}}
 */
export function countedSeconds(buffer, kind) {
  const measured = takeSeconds(buffer, kind);
  if (measured === null)
    return { seconds: null, measured: false, tooLong: false, unmeasured: true };
  return {
    seconds: Math.max(0.1, Math.ceil(measured * 10 - 1e-9) / 10),
    measured: true,
    tooLong: measured > MAX_MEASURED_SECONDS,
  };
}

// Network errors that mean the request never left this machine.
const NEVER_SENT = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
]);

/**
 * Whether a failed fetch can be known not to have sent anything: its error,
 * or an error it was caused by (fetch wraps the socket's error as `cause`,
 * a connection attempt to several addresses as an AggregateError), carries
 * one of the NEVER_SENT codes.
 * @param {unknown} error
 * @returns {boolean}
 */
export function neverSent(error) {
  const seen = new Set();
  const visit = (value) => {
    if (!value || typeof value !== 'object' || seen.has(value)) return false;
    seen.add(value);
    if (NEVER_SENT.has(value.code)) return true;
    if (Array.isArray(value.errors) && value.errors.some(visit)) return true;
    return visit(value.cause);
  };
  return visit(error);
}

/** Read at most `maxBytes` of a fetch answer as JSON; throws past the cap. */
async function readJsonCapped(response, maxBytes, signal) {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new Error('answer too large');
  }
  if (!response.body || typeof response.body.getReader !== 'function')
    return JSON.parse(await response.text());
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new Error('answer too large');
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// What a refusal from the transcription interface means. A model the vendor
// does not know is told apart from every other 400 or 404 by its code or by
// the words "model" and "does not exist" / "not found" in its message.
function refusal(status, error) {
  const code = String(error?.code || '').toLowerCase();
  const message = String(error?.message || '');
  if (
    (status === 404 || status === 400) &&
    (code === 'model_not_found' ||
      (/\bmodel\b/i.test(message) && /does not exist|not found/i.test(message)))
  )
    return 'model';
  if (status === 401) return 'key';
  if (status === 403) return 'access';
  if (status === 429)
    return code === 'insufficient_quota' || error?.type === 'insufficient_quota'
      ? 'quota'
      : 'rate';
  if (status >= 500) return 'service';
  if (status === 400 || status === 413 || status === 415) return 'audio';
  return 'request';
}

/**
 * @param {{
 *   fetchImpl?: typeof fetch,
 *   environment?: Record<string, string|undefined>,
 *   dir?: string|null,
 *   fs?: object,
 *   now?: () => number,
 *   dayOf?: (ms: number) => string,
 *   locked?: () => boolean,
 *   timeoutMs?: number,
 *   log?: (line: string) => void,
 *   serverName?: string,
 * }} [options] `dir` holds budget.json; null keeps the count in memory.
 *   `serverName` names this server's part of the day in it (budget.js).
 */
export function createJarvisListen({
  fetchImpl = (...args) => globalThis.fetch(...args),
  environment = process.env,
  dir = null,
  fs = fsp,
  now = Date.now,
  dayOf,
  locked = () => false,
  timeoutMs = LISTEN_TIMEOUT_MS,
  log = () => {},
  serverName,
} = {}) {
  const budget = createVoiceBudget({
    dir: dir && fs ? dir : null,
    ...(serverName ? { serverName } : {}),
    fs,
    now,
    ...(dayOf ? { dayOf } : {}),
    limit: () => resolveDailySeconds(environment.JARVIS_LISTEN_DAILY_SECONDS),
    perMinute: LISTEN_PER_MINUTE,
    warn: (line) =>
      log(String(line).replace('the voice budget', 'the listening budget')),
  });
  let cooling = null;
  const apiKey = () => cleanApiKey(environment.OPENAI_API_KEY);
  const isLocked = () => {
    try {
      return Boolean(locked());
    } catch {
      return true;
    }
  };
  const model = () => {
    const value = String(environment.OPENAI_TRANSCRIBE_MODEL || '').trim();
    return MODEL_ID.test(value) && !/realtime|tts/i.test(value)
      ? value
      : OPENAI_TRANSCRIBE_DEFAULT_MODEL;
  };
  const fail = (code, kind, status) => ({
    ok: false,
    code,
    note: LISTEN_NOTES[kind],
    ...(status ? { status } : {}),
  });
  const coolingNow = (key) => {
    if (cooling && (cooling.key !== key || now() >= cooling.until))
      cooling = null;
    return cooling;
  };

  async function request(name, take, key, signal) {
    const form = new FormData();
    form.append(
      'file',
      new Blob([take.audio], { type: take.type }),
      `take.${take.ext}`,
    );
    form.append('model', name);
    form.append('response_format', 'json');
    let response;
    try {
      response = await fetchImpl(OPENAI_TRANSCRIBE_URL, {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
        body: form,
        signal,
      });
    } catch (error) {
      // A connection that never went out cannot have been billed: kind
      // 'offline' with no status, which unbilled() gives back. A timeout or
      // a connection lost after the request was sent may have been billed.
      throw new VoiceFailure(
        !signal.aborted && neverSent(error) ? 'offline' : 'timeout',
      );
    }
    if (!response.ok) {
      let error = null;
      try {
        error = (await readJsonCapped(response, MAX_ERROR_BYTES, signal))
          ?.error;
      } catch {
        await response.body?.cancel().catch(() => {});
      }
      throw new VoiceFailure(refusal(response.status, error), response.status);
    }
    let data;
    try {
      data = await readJsonCapped(response, MAX_ANSWER_BYTES, signal);
    } catch {
      throw new VoiceFailure(
        signal.aborted ? 'timeout' : 'service',
        signal.aborted ? null : response.status,
      );
    }
    if (typeof data?.text !== 'string')
      throw new VoiceFailure('service', response.status);
    return data.text.replace(/\p{Cc}/gu, ' ').trim();
  }

  return {
    /** Whether a take would be heard now: Jarvis on and the OpenAI key set. */
    status() {
      if (!jarvisEnabled(environment))
        return { ready: false, note: LISTEN_NOTES.off };
      if (!apiKey()) return { ready: false, note: LISTEN_NOTES.unset };
      if (isLocked()) return { ready: false, note: LISTEN_NOTES.locked };
      const cool = coolingNow(apiKey());
      return cool
        ? { ready: false, note: LISTEN_NOTES[cool.kind] }
        : { ready: true, note: '' };
    },
    /**
     * The day's count: { day, seconds, limit, by (seconds per server) }, and
     * `stale` (a ledger file could not be read just now: the last numbers) or
     * `closed` (an unreadable ledger closed the day), present only then.
     */
    budget: async () => {
      const { day, chars, limit, by, stale, closed } = await budget.status();
      return {
        day,
        seconds: chars,
        limit,
        by,
        ...(stale ? { stale: true } : {}),
        ...(closed ? { closed: true } : {}),
      };
    },
    /**
     * Hear one take: { audio: Buffer, contentType, seconds (the page's
     * X-Jarvis-Seconds: a hint, not used to count; the take is measured) }.
     * @returns {Promise<{ok: true, text: string, seconds: number, engine: 'openai', model: string} | {ok: false, code: string, note: string, status?: number}>}
     */
    async hear({ audio, contentType, signal } = {}) {
      if (!jarvisEnabled(environment)) return fail('KEY_NOT_SET', 'off');
      const kind = listenType(contentType);
      if (!kind) return fail('AUDIO', 'type', 415);
      if (!audio?.length) return fail('AUDIO', 'empty');
      if (audio.length > MAX_LISTEN_BYTES) return fail('AUDIO', 'large', 413);
      const key = apiKey();
      if (!key) return fail('KEY_NOT_SET', 'unset');
      if (isLocked()) return fail('KEY_NOT_SET', 'locked');
      const cool = coolingNow(key);
      if (cool) return fail('UPSTREAM', cool.kind);
      // Measured before anything is counted or sent; the header is a hint
      // only and never changes the count.
      const { seconds, tooLong, unmeasured } = countedSeconds(audio, kind.ext);
      if (unmeasured) return fail('AUDIO', 'unmeasured', 400);
      if (tooLong) return fail('AUDIO', 'long', 413);
      if (!budget.takeRequest()) return fail('RATE', 'minute');
      const counted = Math.ceil(seconds);
      const day = await budget.reserve(counted);
      // null: the count could not be read, or its part not saved, just now.
      // Not the day: BUSY (try again in a second), the minute's slot back,
      // nothing sent and nothing counted.
      if (day === null) {
        budget.releaseRequest();
        return fail('BUSY', 'busy');
      }
      // false: the day is closed or its ceiling would be passed.
      if (!day) {
        budget.releaseRequest();
        return fail('LIMIT', 'limit');
      }
      const deadline = AbortSignal.any([
        AbortSignal.timeout(timeoutMs),
        ...(signal ? [signal] : []),
      ]);
      const take = { audio, ...kind };
      let name = model();
      try {
        let text;
        try {
          text = await request(name, take, key, deadline);
        } catch (failure) {
          if (
            failure?.kind !== 'model' ||
            name === OPENAI_TRANSCRIBE_FALLBACK_MODEL
          )
            throw failure;
          name = OPENAI_TRANSCRIBE_FALLBACK_MODEL;
          text = await request(name, take, key, deadline);
        }
        const result = {
          ok: true,
          text,
          seconds,
          engine: 'openai',
          model: name,
        };
        if (JSON.stringify(result).includes(key))
          throw new VoiceFailure('service');
        return result;
      } catch (failure) {
        const known = failure instanceof VoiceFailure;
        const what =
          known && LISTEN_NOTES[failure.kind] ? failure.kind : 'service';
        // A refusal is not billed: its seconds go back to the day. A timeout
        // or a lost connection may have been billed, so its seconds stay
        // (voice.js's own rule, unbilled()).
        if (unbilled(failure)) await budget.refund(counted, day);
        if (COOLS_DOWN.has(what))
          cooling = { key, kind: what, until: now() + KEY_COOLDOWN_MS };
        log(
          `[jarvis] listen failed: ${LISTEN_NOTES[what]}${
            known && Number.isInteger(failure.status)
              ? ` (HTTP ${failure.status})`
              : ''
          }`,
        );
        return fail(what === 'audio' ? 'AUDIO' : 'UPSTREAM', what);
      }
    },
    /** Resolves when every count and save that was started has finished. */
    settled: () => budget.settled(),
  };
}

/**
 * The route POST /api/jarvis/listen for `listen` (from createJarvisListen),
 * answering as the other /api/jarvis routes do: JSON, no-store, a fixed note.
 * The body is the take itself; a declared length over 2 MB is answered 413
 * after the body was drained unread. A body that grows past 2 MB without declaring its
 * length loses its connection (request.js's readRequestBodyCapped stops
 * reading it). How long a body may take to arrive is the server's own
 * request timeout. In server/providers/jarvis.js the app mounts it with
 *   const listen = createJarvisListen({ fetchImpl, environment, dir: listenDir(countsDir), fs, now, log, serverName });
 *   routes['/listen'] = createListenRoute(listen);
 * and answers '/status' with `listen: { ...listen.status(), budget: await
 * listen.budget() }`: the readiness beside the day's count.
 * @param {ReturnType<typeof createJarvisListen>} listen
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 */
export function createListenRoute(listen) {
  const send = (res, status, body) => {
    if (res.writableEnded || res.destroyed) return;
    res.statusCode = status;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(JSON.stringify(body));
  };
  const answer = (res, result) => {
    if (result.ok) return send(res, 200, result);
    if (result.code === 'RATE') res.setHeader('Retry-After', '60');
    if (result.code === 'BUSY') res.setHeader('Retry-After', '1');
    return send(res, result.status ?? STATUS_BY_CODE[result.code] ?? 502, {
      ok: false,
      code: result.code,
      note: result.note,
    });
  };
  return async (req, res) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return send(res, 405, { error: 'Method not allowed' });
    }
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > MAX_LISTEN_BYTES) {
      // The body is read to its end and dropped (nothing is kept) before
      // the answer, so the answer reaches the client instead of a reset
      // connection; the server's request timeout bounds the wait.
      await new Promise((resolve) => {
        req.once('end', resolve);
        req.once('close', resolve);
        req.resume();
      });
      return answer(res, {
        ok: false,
        code: 'AUDIO',
        note: LISTEN_NOTES.large,
        status: 413,
      });
    }
    const gone = new AbortController();
    const disconnect = () => {
      if (!res.writableEnded) gone.abort();
    };
    res.once('close', disconnect);
    try {
      let audio;
      try {
        audio = await readRequestBodyCapped(req, MAX_LISTEN_BYTES);
      } catch (error) {
        return answer(res, {
          ok: false,
          code: 'AUDIO',
          note:
            error?.code === 'BODY_TOO_LARGE'
              ? LISTEN_NOTES.large
              : LISTEN_NOTES.slow,
          status: error?.code === 'BODY_TOO_LARGE' ? 413 : 400,
        });
      }
      answer(
        res,
        await listen.hear({
          audio,
          contentType: req.headers['content-type'],
          seconds: req.headers['x-jarvis-seconds'],
          signal: gone.signal,
        }),
      );
    } catch {
      send(res, 502, {
        ok: false,
        code: 'UPSTREAM',
        note: LISTEN_NOTES.service,
      });
    } finally {
      res.off('close', disconnect);
    }
  };
}

/** Where the listening count lives inside Jarvis's cache folder. */
export const listenDir = (cacheDir) =>
  cacheDir ? path.join(cacheDir, 'listen') : null;
