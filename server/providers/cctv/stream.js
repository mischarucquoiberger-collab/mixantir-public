/** Bounded, demand-owned HLS sessions. No subprocess, disk cache or idle sweep. */
import { randomUUID } from 'node:crypto';

/** CCTV_HLS_SESSIONS: relay sessions at once, 6 when unset, clamped 1 to 6. */
export function hlsSessionsFromEnv(value) {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) ? Math.min(6, Math.max(1, n)) : 6;
}

export const HLS_LIMITS = Object.freeze({
  sessions: hlsSessionsFromEnv(process.env.CCTV_HLS_SESSIONS),
  // No operator gets more than a normal viewer pair from this relay.
  sessionsPerOrigin: 2,
  leasesPerSession: 8,
  playlistBytes: 256 * 1024,
  // High-resolution cameras can exceed 4 MiB in a single ten-second TS segment.
  // Retained data still shares the independent 24 MiB session budget below.
  segmentBytes: 8 * 1024 * 1024,
  sessionBytes: 24 * 1024 * 1024,
  segments: 6,
  // A session that starts takes the newest listed segments that cover at
  // least coldStartMs, at most coldStartSegments: the older ones are behind
  // real time before the first picture is shown. With 2, a DelDOT player sat
  // at the very end of the list and froze 5 times in 90 s (2026-11-29).
  coldStartSegments: 6,
  coldStartMs: 30000,
  // An agency's own PROGRAM-DATE-TIME dates a segment only when it is not
  // later than the segment's arrival here and not more than this much
  // earlier than the relay's own estimate; otherwise the estimate. A clock
  // one hour slow said "shown 3600 s behind", five minutes fast said 0.
  agencyClockSlackMs: 120 * 1000,
  // Playlist poll: every pollMs, as this morning (a shorter poll on short
  // target durations doubled the requests for no measured gain).
  pollMs: 2000,
  // A camera whose playlist answered 404/410 twice is not asked for video
  // again for unavailableNotFoundMs, doubling with each further pair while
  // it stays not found, at most unavailableNotFoundMaxMs; one whose source
  // failed three polls in a row: unavailableFailedMs, doubling, at most
  // unavailableFailedMaxMs. A delivered segment forgets both counts, and a
  // camera that delivered one within unavailableRecentMs is never marked
  // for longer than unavailableRecentMaxMs (DelDOT answers 404 for 8 to 20 s
  // while a stream starts or hiccups).
  unavailableNotFoundMs: 90 * 1000,
  unavailableNotFoundMaxMs: 30 * 60 * 1000,
  unavailableFailedMs: 60 * 1000,
  unavailableFailedMaxMs: 10 * 60 * 1000,
  unavailableRecentMs: 5 * 60 * 1000,
  unavailableRecentMaxMs: 90 * 1000,
  unavailableRemembered: 512,
  // A camera's failed polls count across its sessions (SPEC 22.14): a lease
  // that ends between two polls does not wipe them. A delivered segment, a
  // mark, or this long without a further failure forgets them.
  failedPollsKeptMs: 5 * 60 * 1000,
  // A camera of a paused operator (the census's breaker, SPEC 22.14) is
  // refused with a Retry-After of the pause's rest, at most this.
  pausedRetryMaxMs: 300 * 1000,
  idleMs: 15000,
  // A lease lasts the longest held segment plus 10 s, at least idleMs, at most
  // this: hls.js asks again only one segment later (DelDOT: up to ~20 s).
  leaseMaxMs: 70000,
  timeoutMs: 10000,
  readyMs: 12000,
  // Stopped cameras whose numbering a new session continues (oldest forgotten).
  remembered: 64,
});

/** Refuse redirects; count actual streamed bytes, including chunked responses. */
export async function fetchHlsBytes(
  url,
  {
    fetchImpl = fetch,
    signal,
    maxBytes,
    timeoutMs = HLS_LIMITS.timeoutMs,
  } = {},
) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, timeoutMs);
  let reader;
  let response;
  try {
    controller.signal.throwIfAborted();
    response = await fetchImpl(url, {
      redirect: 'error',
      signal: controller.signal,
      headers: { 'User-Agent': 'gods-eye-view-cctv-proxy/1.0' },
    });
    if (
      !response.ok ||
      response.redirected ||
      (response.url && new URL(response.url).href !== new URL(url).href)
    )
      throw Object.assign(new Error('HLS upstream refused'), {
        status: response.status,
      });
    if (Number(response.headers.get('content-length')) > maxBytes)
      throw new Error('HLS response too large');
    reader = response.body?.getReader?.();
    if (!reader) throw new Error('HLS response is not streamable');
    const chunks = [];
    let length = 0;
    for (;;) {
      controller.signal.throwIfAborted();
      const { done, value } = await reader.read();
      controller.signal.throwIfAborted();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) throw new Error('HLS response too large');
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, length);
  } finally {
    controller.abort();
    if (reader) await reader.cancel().catch(() => {});
    else await response?.body?.cancel().catch(() => {});
    reader?.releaseLock();
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

// Wowza (DelDOT) puts a viewer-session token, `_w<digits>_`, in its chunklist
// and segment names; after a 403 the master playlist hands out a new one. The
// same sequence number under a new token is the same video, not a restart.
const sameSegment = (a, b) => {
  const strip = (uri) => uri.replace(/_w\d+_(?=[^/]*$)/, '_w_');
  return strip(a) === strip(b);
};

export function sameOriginHlsUrl(value, base) {
  const url = new URL(value, base);
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.origin !== new URL(base).origin ||
    url.username ||
    url.password
  )
    throw new Error('HLS reference escapes registered origin');
  return url.href;
}

/** A Retry-After value (whole seconds or an HTTP date) as ms from `now`, else null. */
export function retryAfterMs(value, now = Date.now()) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const at = /^\d+$/.test(text) ? now + Number(text) * 1000 : Date.parse(text);
  return Number.isFinite(at) && at > now ? at - now : null;
}

/**
 * How one upstream request ended, in the census's words (onAir.js
 * probeHlsPlaylistAnswer, SPEC 22.13): `failure` when the host did not
 * answer (no response: a timeout or a connection error; a 5xx, a 403 or a
 * 429; a 2xx whose body never arrived); every other ending is an answer. A
 * 429 or 503 passes its Retry-After on as `retryAfterMs`.
 */
export function hostAnswer(response, error) {
  const answer = { failure: false, retryAfterMs: null };
  if (!error) return answer;
  if (!response) return { failure: true, retryAfterMs: null };
  const { status } = response;
  if (status === 404 || status === 410) return answer;
  if (status === 403 || status === 429 || status >= 500)
    return {
      failure: true,
      retryAfterMs:
        status === 429 || status === 503
          ? retryAfterMs(response.headers?.get?.('retry-after'))
          : null,
    };
  if (
    response.ok &&
    (error?.name === 'AbortError' ||
      error?.name === 'TimeoutError' ||
      error instanceof TypeError)
  )
    return { failure: true, retryAfterMs: null };
  return answer;
}

/** Only clear MPEG-TS media playlists: encrypted, fMP4 and byte ranges fail closed. */
export function parseHlsMedia(text, base, limit = HLS_LIMITS.segments) {
  if (
    !text.startsWith('#EXTM3U') ||
    /#EXT-X-(?:KEY|MAP|BYTERANGE|I-FRAMES-ONLY)/.test(text)
  )
    throw new Error('Unsupported HLS playlist');
  let seq = 0;
  let duration = null;
  let discontinuity = false;
  // The agency's own clock: a PROGRAM-DATE-TIME applies to the next segment
  // and, until a discontinuity, carries down the list by the durations.
  let pdt = null;
  let targetDuration = 0;
  const segments = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('#EXT-X-TARGETDURATION:')) {
      const value = Number(line.slice(22));
      if (Number.isFinite(value) && value > 0 && value <= 60)
        targetDuration = Math.ceil(value);
    } else if (line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) {
      const at = Date.parse(line.slice(25));
      if (Number.isFinite(at)) pdt = at;
    } else if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      seq = Number(line.slice(22));
      if (!Number.isSafeInteger(seq) || seq < 0)
        throw new Error('Invalid media sequence');
    } else if (line === '#EXT-X-DISCONTINUITY') {
      discontinuity = true;
    } else if (line.startsWith('#EXTINF:')) {
      duration = Number.parseFloat(line.slice(8));
      if (!Number.isFinite(duration) || duration <= 0 || duration > 60)
        throw new Error('Invalid segment duration');
    } else if (line && !line.startsWith('#')) {
      if (duration === null || !Number.isSafeInteger(seq))
        throw new Error('Invalid HLS segment');
      const uri = sameOriginHlsUrl(line, base);
      if (!new URL(uri).pathname.endsWith('.ts'))
        throw new Error('Only MPEG-TS segments are supported');
      const previous = segments.at(-1);
      const at =
        pdt ??
        (previous?.pdt != null && !discontinuity
          ? previous.pdt + previous.duration * 1000
          : null);
      segments.push({ seq: seq++, duration, uri, discontinuity, pdt: at });
      discontinuity = false;
      duration = null;
      pdt = null;
    }
  }
  const listed = segments.slice(-limit);
  listed.targetDuration = targetDuration;
  return listed;
}

export function createHlsPuller({
  fetchImpl = fetch,
  limits = HLS_LIMITS,
  // What the relay learns about a camera's video, for the on-air census
  // (onAir.js): 'on' when a segment arrived, 'off' with { kind, ms } when a
  // video-unavailable mark is set. It never changes the relay's behaviour.
  onVerdict = null,
  // The operator's pause (SPEC 22.14), optional: { paused(pack), note(pack,
  // { failure, retryAfterMs }) }. paused() is true, or the pause's rest in
  // ms, while the census's breaker holds the pack: its cameras are refused
  // without a request and a running session stops at its next poll. note()
  // hears how every upstream request of a camera of a known pack ended.
  // Without a gate the relay behaves as before.
  gate = null,
} = {}) {
  const tell = (cameraId, verdict, detail) => {
    try {
      onVerdict?.(cameraId, verdict, detail);
    } catch {
      /* the census never fails the relay */
    }
  };
  /** Ms of the pause of `pack` the relay obeys (at most pausedRetryMaxMs), else 0. */
  const pausedFor = (pack) => {
    if (!gate || pack == null) return 0;
    let value;
    try {
      value = gate.paused(pack);
    } catch {
      return 0; // the census never fails the relay
    }
    if (!value) return 0;
    const most = limits.pausedRetryMaxMs ?? HLS_LIMITS.pausedRetryMaxMs;
    return typeof value === 'number' && Number.isFinite(value) && value > 0
      ? Math.min(most, Math.ceil(value))
      : most;
  };
  const noteHost = (entry, result) => {
    if (!gate || entry.pack == null) return;
    try {
      gate.note(entry.pack, result);
    } catch {
      /* the census never fails the relay */
    }
  };
  const active = new Map();
  // Where a stopped camera's numbering ended. A player may still be watching
  // the same playlist address, and RFC 8216 section 6.2.2 forbids its Media
  // Sequence and Discontinuity Sequence Numbers to go down. Bounded, no timer.
  const memory = new Map();
  // Cameras whose video is not on air: cameraId -> time the mark ends.
  const marked = new Map();
  let closed = false;
  /** Milliseconds left on a camera's video-unavailable mark, else 0. */
  const unavailable = (cameraId) => {
    const until = marked.get(cameraId);
    if (until === undefined) return 0;
    const left = until - Date.now();
    if (left > 0) return left;
    marked.delete(cameraId);
    return 0;
  };
  // Per camera: marks in a row of each kind, the last delivered segment, and
  // the failed polls (and 404/410 answers) in a row since then that a new
  // session starts from (failedPolls, notFoundPolls, failedPollAt).
  const history = new Map();
  const remembered = () =>
    limits.unavailableRemembered ?? HLS_LIMITS.unavailableRemembered;
  const limit = (name) => limits[name] ?? HLS_LIMITS[name];
  /** The length of the camera's next mark of `kind` ('notFound' or 'failed'). */
  const markMs = (cameraId, kind) => {
    const h = history.get(cameraId) ?? { notFound: 0, failed: 0 };
    const n = h[kind]++;
    history.delete(cameraId);
    history.set(cameraId, h);
    while (history.size > remembered())
      history.delete(history.keys().next().value);
    const [base, most] =
      kind === 'notFound'
        ? [limit('unavailableNotFoundMs'), limit('unavailableNotFoundMaxMs')]
        : [limit('unavailableFailedMs'), limit('unavailableFailedMaxMs')];
    let ms = Math.min(most, base * 2 ** Math.min(n, 30));
    if (
      h.segmentAt !== undefined &&
      Date.now() - h.segmentAt <= limit('unavailableRecentMs')
    )
      ms = Math.min(ms, limit('unavailableRecentMaxMs'));
    return ms;
  };
  const delivered = (cameraId, at) => {
    tell(cameraId, 'on');
    history.delete(cameraId);
    history.set(cameraId, { notFound: 0, failed: 0, segmentAt: at });
    while (history.size > remembered())
      history.delete(history.keys().next().value);
  };
  /** Keep a camera's failed polls in a row for its next session (SPEC 22.14). */
  const keepPolls = (cameraId, failedPolls, notFoundPolls) => {
    const h = history.get(cameraId);
    if (!h && !failedPolls && !notFoundPolls) return;
    const kept = h ?? { notFound: 0, failed: 0 };
    kept.failedPolls = failedPolls;
    kept.notFoundPolls = notFoundPolls;
    kept.failedPollAt = failedPolls ? Date.now() : undefined;
    history.delete(cameraId);
    history.set(cameraId, kept);
    while (history.size > remembered())
      history.delete(history.keys().next().value);
  };
  /** The failed polls a new session of the camera starts from. */
  const keptPolls = (cameraId) => {
    const h = history.get(cameraId);
    if (
      !h?.failedPolls ||
      Date.now() - h.failedPollAt > limit('failedPollsKeptMs')
    )
      return { failures: 0, notFound: 0 };
    return { failures: h.failedPolls, notFound: h.notFoundPolls ?? 0 };
  };
  const mark = (cameraId, ms, kind) => {
    marked.delete(cameraId);
    marked.set(cameraId, Date.now() + ms);
    while (marked.size > remembered())
      marked.delete(marked.keys().next().value);
    tell(cameraId, 'off', { kind, ms });
  };
  const remember = (entry) => {
    if (!entry.nextSeq) return;
    // The discontinuity number buildPlaylist gives the last held segment.
    let discontinuity = entry.discontinuitiesRemoved;
    let previous;
    for (const segment of [...entry.segments.values()].sort(
      (a, b) => a.seq - b.seq,
    )) {
      if (
        segment.discontinuity ||
        (previous !== undefined && segment.seq !== previous + 1)
      )
        discontinuity++;
      previous = segment.seq;
    }
    memory.delete(entry.cameraId);
    memory.set(entry.cameraId, {
      nextSeq: entry.nextSeq,
      discontinuity,
      targetDuration: entry.targetDuration,
    });
    while (memory.size > (limits.remembered ?? HLS_LIMITS.remembered))
      memory.delete(memory.keys().next().value);
  };
  const stop = (cameraId, token) => {
    const entry = active.get(cameraId);
    if (!entry || (token && token !== entry.token)) return;
    active.delete(cameraId);
    remember(entry);
    entry.stopping = true;
    entry.controller.abort();
    clearTimeout(entry.timer);
    for (const lease of entry.leases.values()) clearTimeout(lease.timer);
    entry.leases.clear();
    entry.segments.clear();
    entry.upstream.clear();
    entry.bytes = 0;
  };
  const release = (cameraId, leaseId) => {
    const entry = active.get(cameraId);
    const lease = entry?.leases.get(leaseId);
    if (!lease) return;
    clearTimeout(lease.timer);
    entry.leases.delete(leaseId);
    if (!entry.leases.size) stop(cameraId, entry.token);
  };
  const touch = (entry, leaseId, create = false, purpose) => {
    let lease = entry.leases.get(leaseId);
    if (!lease) {
      if (!create || entry.leases.size >= limits.leasesPerSession)
        throw new Error('HLS lease capacity reached');
      lease = { purpose: 'tile' };
      entry.leases.set(leaseId, lease);
    }
    if (purpose) lease.purpose = purpose === 'viewer' ? 'viewer' : 'tile';
    entry.touchedAt = Date.now();
    clearTimeout(lease.timer);
    lease.timer = setTimeout(
      () => release(entry.cameraId, leaseId),
      Math.min(
        limits.leaseMaxMs ?? HLS_LIMITS.leaseMaxMs,
        Math.max(
          limits.idleMs,
          entry.longest && 1000 * (Math.ceil(entry.longest) + 10),
        ),
      ),
    );
    lease.timer.unref?.();
  };
  // Every upstream request tells the gate how it ended (SPEC 22.14); one
  // that the relay's own stop cut short says nothing about the host.
  const read = async (entry, url, maxBytes) => {
    let response = null;
    const capture = async (target, init) => {
      response = await fetchImpl(target, init);
      return response;
    };
    try {
      const body = await fetchHlsBytes(url, {
        fetchImpl: capture,
        signal: entry.controller.signal,
        maxBytes,
        timeoutMs: limits.timeoutMs,
      });
      noteHost(entry, hostAnswer(response, null));
      return body;
    } catch (error) {
      if (!entry.stopping) noteHost(entry, hostAnswer(response, error));
      throw error;
    }
  };
  // A playlist (not a segment) that the agency says is not there.
  const readPlaylist = async (entry, url) => {
    try {
      return (await read(entry, url, limits.playlistBytes)).toString('utf8');
    } catch (error) {
      if (error?.status === 404 || error?.status === 410) entry.notFound++;
      throw error;
    }
  };
  const pollDelay = () => limits.pollMs;
  const poll = async (entry) => {
    // The operator was paused since the last poll (SPEC 22.14): the session
    // stops and asks nothing. No mark: the camera is not at fault.
    if (pausedFor(entry.pack)) {
      stop(entry.cameraId, entry.token);
      return;
    }
    const notFoundBefore = entry.notFound;
    try {
      let base = entry.chunklistUrl || entry.url;
      let text = await readPlaylist(entry, base);
      if (!text.includes('#EXTINF:')) {
        const variant = text
          .split('\n')
          .map((line) => line.trim())
          .find((line) => line && !line.startsWith('#'));
        if (!variant || !text.includes('#EXT-X-STREAM-INF:'))
          throw new Error('Missing HLS variant');
        base = sameOriginHlsUrl(variant, entry.url);
        text = await readPlaylist(entry, base);
      }
      entry.chunklistUrl = base;
      entry.notFound = 0;
      const segments = parseHlsMedia(text, base, limits.segments);
      entry.targetDuration = Math.max(
        entry.targetDuration,
        segments.targetDuration || 0,
      );
      entry.agencyPdt = segments.some((segment) => segment.pdt != null);
      const newest = segments.at(-1)?.seq ?? -1;
      const restarted =
        newest < entry.upstreamNewest ||
        segments.some((segment) => {
          const prior = entry.upstream.get(segment.seq);
          return prior && !sameSegment(prior, segment.uri);
        });
      if (restarted) {
        entry.upstream.clear();
        entry.pendingDiscontinuity = true;
      }
      entry.upstreamNewest = newest;
      // Cold start (a new session, or the agency restarted): the older
      // listed segments count as seen and are never downloaded. The ones
      // fetched are dated from the newest backwards by their durations: the
      // newest ended by the time the list was read.
      const coldDates = new Map();
      if (!entry.upstream.size) {
        const most = limits.coldStartSegments ?? HLS_LIMITS.coldStartSegments;
        const cover = limits.coldStartMs ?? HLS_LIMITS.coldStartMs;
        let take = 0;
        let covered = 0;
        while (take < segments.length && take < most && covered < cover) {
          covered += 1000 * segments[segments.length - 1 - take].duration;
          take += 1;
        }
        for (const segment of segments.slice(0, segments.length - take))
          entry.upstream.set(segment.seq, segment.uri);
        let begin = Date.now();
        for (const segment of segments.slice(segments.length - take).reverse())
          coldDates.set(segment.seq, (begin -= 1000 * segment.duration));
      }
      for (const segment of segments) {
        if (entry.stopping) return;
        if (entry.upstream.has(segment.seq)) continue;
        const body = await read(entry, segment.uri, limits.segmentBytes);
        if (entry.stopping) return;
        const arrivedAt = Date.now();
        // Evict BEFORE retaining the incoming segment. One bounded download may
        // exist in addition to the cache; no unbounded disk output is possible.
        while (
          entry.segments.size &&
          (entry.bytes + body.length > limits.sessionBytes ||
            entry.segments.size >= limits.segments)
        ) {
          const oldest = entry.segments.keys().next().value;
          const removed = entry.segments.get(oldest);
          entry.bytes -= removed.body.length;
          if (removed.discontinuity) entry.discontinuitiesRemoved++;
          entry.segments.delete(oldest);
        }
        if (body.length > limits.sessionBytes)
          throw new Error('Segment exceeds session budget');
        const seq = entry.nextSeq++;
        // The latest the segment can have begun, or its cold-start date.
        const estimate =
          coldDates.get(segment.seq) ?? arrivedAt - segment.duration * 1000;
        entry.segments.set(seq, {
          ...segment,
          seq,
          body,
          discontinuity: segment.discontinuity || entry.pendingDiscontinuity,
          arrivedAt,
          // The agency's time when it is plausible, else the estimate.
          pdt:
            segment.pdt != null &&
            segment.pdt <= arrivedAt &&
            segment.pdt >= estimate - limit('agencyClockSlackMs')
              ? segment.pdt
              : estimate,
        });
        entry.pendingDiscontinuity = false;
        delivered(entry.cameraId, arrivedAt);
        entry.longest = Math.max(entry.longest, segment.duration);
        entry.targetDuration = Math.max(
          entry.targetDuration,
          Math.ceil(segment.duration),
        );
        entry.upstream.set(segment.seq, segment.uri);
        while (entry.upstream.size > limits.segments * 2)
          entry.upstream.delete(entry.upstream.keys().next().value);
        entry.bytes += body.length;
      }
      // Everything the agency lists right now is held.
      entry.caughtUp = true;
      if (entry.failures) keepPolls(entry.cameraId, 0, 0);
      entry.failures = 0;
    } catch {
      entry.chunklistUrl = null;
      entry.failures++;
      // Two playlist answers of 404/410 in a row: the stream is not on air.
      if (entry.notFound === notFoundBefore) entry.notFound = 0;
      // The counts outlive the session; a poll that the relay's own stop cut
      // short is not counted (SPEC 22.14).
      if (!entry.stopping)
        keepPolls(entry.cameraId, entry.failures, entry.notFound);
      if (entry.notFound >= 2 && !entry.stopping) {
        console.warn(
          `[CCTV] Live video unavailable for ${entry.cameraId}: the source has no such stream`,
        );
        mark(entry.cameraId, markMs(entry.cameraId, 'notFound'), 'notFound');
        keepPolls(entry.cameraId, 0, 0);
        stop(entry.cameraId, entry.token);
        return;
      }
      if (entry.failures >= 3) {
        if (!entry.stopping) {
          console.warn(
            `[CCTV] Live video relay stopped for ${entry.cameraId}: the source failed three times in a row`,
          );
          mark(entry.cameraId, markMs(entry.cameraId, 'failed'), 'failed');
          keepPolls(entry.cameraId, 0, 0);
        }
        stop(entry.cameraId, entry.token);
        return;
      }
    } finally {
      if (!entry.stopping) {
        entry.timer = setTimeout(() => {
          entry.polling = poll(entry);
        }, pollDelay());
        entry.timer.unref?.();
      }
    }
  };
  const isViewer = (entry) =>
    [...entry.leases.values()].some((lease) => lease.purpose === 'viewer');
  /**
   * Ms a camera is refused for without a request: its video-unavailable
   * mark, else the pause of its operator `pack` (SPEC 22.14), else 0.
   */
  const refusal = (cameraId, pack = null) =>
    unavailable(cameraId) || pausedFor(pack);
  // `options.pack`: the camera's pack in the catalog (its operator), which
  // the gate is asked about and told of.
  const ensure = async (cameraId, url, leaseId = 'legacy', options = {}) => {
    if (closed) throw new Error('HLS service closed');
    sameOriginHlsUrl(url, url);
    const pack =
      typeof options.pack === 'string' && options.pack ? options.pack : null;
    const left = refusal(cameraId, pack);
    if (left)
      throw Object.assign(new Error('HLS video unavailable'), {
        code: 'unavailable',
        retryAfterMs: left,
      });
    const purpose = options.purpose === 'viewer' ? 'viewer' : 'tile';
    let entry = active.get(cameraId);
    if (entry && entry.url !== url) {
      stop(cameraId);
      entry = null;
    }
    if (entry) {
      touch(entry, leaseId, true, purpose);
      return entry;
    }
    // Reserve synchronously, before any await: concurrent creation is singleflight.
    const origin = new URL(url).origin;
    const perOrigin = limits.sessionsPerOrigin ?? HLS_LIMITS.sessionsPerOrigin;
    const sameOrigin = () =>
      [...active.values()].filter((e) => new URL(e.url).origin === origin);
    const originFull = () => sameOrigin().length >= perOrigin;
    if (
      purpose === 'viewer' &&
      (active.size >= limits.sessions || originFull())
    ) {
      // The big viewer may stop the least recently touched tile session; of
      // this origin when the origin is full, which frees a pool slot too.
      const victim = (originFull() ? sameOrigin() : [...active.values()])
        .filter((e) => !isViewer(e))
        .sort((a, b) => a.touchedAt - b.touchedAt)[0];
      if (victim) stop(victim.cameraId, victim.token);
    }
    if (active.size >= limits.sessions)
      throw new Error('HLS session capacity reached');
    if (originFull()) throw new Error('HLS origin capacity reached');
    // A camera seen before continues its numbering; its first new segment is
    // a new picture, so it carries a discontinuity.
    const resume = memory.get(cameraId);
    memory.delete(cameraId);
    // The failed polls in a row of the camera's earlier sessions (SPEC 22.14).
    const kept = keptPolls(cameraId);
    entry = {
      cameraId,
      url,
      pack,
      token: randomUUID(),
      controller: new AbortController(),
      segments: new Map(),
      bytes: 0,
      stopping: false,
      failures: kept.failures,
      nextSeq: resume?.nextSeq ?? 0,
      upstream: new Map(),
      leases: new Map(),
      upstreamNewest: -1,
      pendingDiscontinuity: Boolean(resume),
      discontinuitiesRemoved: resume?.discontinuity ?? 0,
      caughtUp: false,
      longest: 0,
      notFound: kept.notFound,
      // Served EXT-X-TARGETDURATION: the largest seen, never lower.
      targetDuration: resume?.targetDuration ?? 0,
      agencyPdt: false,
      servedFrom: -1,
      touchedAt: Date.now(),
    };
    active.set(cameraId, entry);
    touch(entry, leaseId, true, purpose);
    entry.polling = poll(entry);
    return entry;
  };
  // Two held segments, or the whole listing of a stream that is just starting:
  // a DelDOT stream nobody watched lists one long segment (18 s measured) and
  // the next can take longer than readyMs to appear.
  const playable = (entry) =>
    entry.segments.size >= 2 || (entry.caughtUp && entry.segments.size > 0);
  const waitReady = async (entry, signal) => {
    const until = Date.now() + limits.readyMs;
    while (!entry.stopping && !signal?.aborted && Date.now() < until) {
      if (playable(entry)) return true;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return false;
  };
  const buildPlaylist = async (entry, cameraId, leaseId = 'legacy') => {
    if (entry.stopping || !playable(entry)) return null;
    touch(entry, leaseId);
    const held = [...entry.segments.values()].sort((a, b) => a.seq - b.seq);
    const targetDuration = Math.max(
      entry.targetDuration,
      Math.ceil(Math.max(...held.map((s) => s.duration))),
    );
    // The newest held segments that cover three target durations (RFC 8216
    // 6.2.2); the start never moves back, so MEDIA-SEQUENCE never goes down.
    let start = held.length - 1;
    let total = held[start].duration;
    while (start > 0 && total < 3 * targetDuration)
      total += held[--start].duration;
    entry.servedFrom = Math.max(entry.servedFrom, held[start].seq);
    const segments = held.filter((s) => s.seq >= entry.servedFrom);
    let discontinuities = entry.discontinuitiesRemoved;
    let previous;
    const tagged = new Set();
    for (const segment of held) {
      const tag =
        segment.discontinuity ||
        (previous !== undefined && segment.seq !== previous + 1);
      if (tag && segment.seq < entry.servedFrom) discontinuities++;
      else if (tag) tagged.add(segment.seq);
      previous = segment.seq;
    }
    const lines = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      `#EXT-X-TARGETDURATION:${targetDuration}`,
      `#EXT-X-MEDIA-SEQUENCE:${segments[0].seq}`,
      `#EXT-X-DISCONTINUITY-SEQUENCE:${discontinuities}`,
    ];
    for (const segment of segments) {
      lines.push(
        `#EXT-X-PROGRAM-DATE-TIME:${new Date(segment.pdt).toISOString()}`,
      );
      if (tagged.has(segment.seq)) lines.push('#EXT-X-DISCONTINUITY');
      lines.push(
        `#EXTINF:${segment.duration.toFixed(3)},`,
        `/api/cctv/media/${encodeURIComponent(cameraId)}/seg_${segment.seq}.ts?session=${entry.token}&lease=${encodeURIComponent(leaseId)}`,
      );
    }
    return lines.join('\n') + '\n';
  };
  const getSegment = (cameraId, token, seq, leaseId = 'legacy') => {
    const entry = active.get(cameraId);
    if (!entry || entry.token !== token || !entry.leases.has(leaseId))
      return null;
    const body = entry.segments.get(seq)?.body;
    if (body) touch(entry, leaseId);
    return body || null;
  };
  const shutdown = async () => {
    closed = true;
    const entries = [...active.values()];
    for (const entry of entries) stop(entry.cameraId);
    memory.clear();
    marked.clear();
    history.clear();
    await Promise.allSettled(entries.map((entry) => entry.polling));
  };
  return {
    ensure,
    waitReady,
    buildPlaylist,
    getSegment,
    stop,
    release,
    shutdown,
    remembered: () => memory.size,
    unavailable,
    refusal,
    stats: () => {
      const now = Date.now();
      for (const cameraId of [...marked.keys()]) unavailable(cameraId);
      return {
        sessions: active.size,
        bytes: [...active.values()].reduce((total, e) => total + e.bytes, 0),
        unavailable: marked.size,
        streams: [...active.values()].map((e) => {
          const newest = [...e.segments.values()].at(-1);
          return {
            cameraId: e.cameraId,
            purpose: isViewer(e) ? 'viewer' : 'tile',
            leases: e.leases.size,
            segments: e.segments.size,
            // How long ago the newest held segment arrived from the agency.
            edgeLagMs: newest ? now - newest.arrivedAt : null,
            targetDurationS: e.targetDuration || null,
            agencyProgramDateTime: e.agencyPdt,
          };
        }),
      };
    },
  };
}
