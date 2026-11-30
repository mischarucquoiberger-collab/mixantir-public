import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createHlsPuller,
  fetchHlsBytes,
  parseHlsMedia,
  HLS_LIMITS,
  hlsSessionsFromEnv,
} from '../../server/providers/cctv/stream.js';
const playlist =
  '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:12\n#EXTINF:2,\na.ts\n#EXTINF:2,\nb.ts\n#EXTINF:2,\nc.ts\n';
const base = 'https://camera.example/live/list.m3u8';
// The session and byte counts of stats(); the per-stream facts are tested below.
const counts = ({ sessions, bytes }) => ({ sessions, bytes });

test('high-resolution HLS segments play while the retained session cache stays bounded', async (t) => {
  // Giroc publishes roughly ten-second TS segments; one measured 6,437,120
  // bytes. The former 4 MiB download cap rejected it before playback began.
  const segmentBytes = 6_437_120;
  const master =
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4570000\ntracks-v1a1/mono.m3u8\n';
  const media =
    '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n' +
    [0, 1, 2, 3, 4].map((i) => `#EXTINF:10.272,\n${i}.ts\n`).join('');
  const manager = createHlsPuller({
    limits: { ...HLS_LIMITS, pollMs: 100000 },
    fetchImpl: async (url) => {
      if (url === base) return new Response(master);
      if (url === 'https://camera.example/live/tracks-v1a1/mono.m3u8')
        return new Response(media);
      const match =
        /^https:\/\/camera\.example\/live\/tracks-v1a1\/([0-4])\.ts$/.exec(url);
      if (!match) throw new Error('Unexpected playlist reference');
      // No Content-Length: the actual streamed bytes must also be accepted.
      return new Response(Buffer.alloc(segmentBytes, Number(match[1])));
    },
  });
  t.after(() => manager.shutdown());
  const entry = await manager.ensure('giroc', base);
  await entry.polling;
  const result = await manager.buildPlaylist(entry, 'giroc');
  assert.ok(result, 'large valid segments should produce a playable playlist');
  // A cold start holds the newest listed segments that cover 30 s: 2.ts,
  // 3.ts and 4.ts (3 x 10.272 s).
  assert.match(result, /#EXT-X-MEDIA-SEQUENCE:0\n/);
  assert.ok(manager.getSegment('giroc', entry.token, 3) === null);
  const newest = manager.getSegment('giroc', entry.token, 2);
  assert.equal(newest.length, segmentBytes);
  assert.equal(newest[0], 4);
  assert.deepEqual(counts(manager.stats()), { sessions: 1, bytes: 19_311_360 });
});

test('HLS downloads still reject declared and chunked bodies above 8 MiB', async () => {
  for (const declared of [true, false]) {
    let chunks = 0;
    let cancelled = false;
    await assert.rejects(
      fetchHlsBytes(base, {
        maxBytes: HLS_LIMITS.segmentBytes,
        fetchImpl: async () =>
          new Response(
            declared
              ? 'small body'
              : new ReadableStream({
                  pull(controller) {
                    // Each chunk fits on its own; only their cumulative size
                    // crosses the cap. Leave it open to verify cancellation.
                    controller.enqueue(
                      Buffer.alloc(4 * 1024 * 1024 + (++chunks === 2 ? 1 : 0)),
                    );
                  },
                  cancel() {
                    cancelled = true;
                  },
                }),
            {
              headers: declared
                ? { 'content-length': String(8 * 1024 * 1024 + 1) }
                : {},
            },
          ),
      }),
      /HLS response too large/,
    );
    if (!declared) assert.equal(cancelled, true);
  }
});

test('playlist parser uses sequence, refuses escaping and unsupported references', () => {
  assert.deepEqual(
    parseHlsMedia(playlist, base).map((s) => s.seq),
    [12, 13, 14],
  );
  for (const bad of [
    playlist.replace('a.ts', 'https://evil.example/a.ts'),
    playlist.replace('a.ts', '//evil.example/a.ts'),
    '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128\n' + playlist,
    playlist.replace('12', '-1'),
    playlist.replace('2,', 'Infinity,'),
  ])
    assert.throws(() => parseHlsMedia(bad, base));
});

test('downloads reject redirect responses, oversized declared and chunked bodies', async () => {
  let init;
  await assert.rejects(
    fetchHlsBytes(base, {
      maxBytes: 5,
      fetchImpl: async (_url, options) => {
        init = options;
        return new Response('', {
          status: 302,
          headers: { Location: 'https://evil.example' },
        });
      },
    }),
  );
  assert.equal(init.redirect, 'error');
  await assert.rejects(
    fetchHlsBytes(base, {
      maxBytes: 5,
      fetchImpl: async () => new Response('abcdef'),
    }),
  );
  await assert.rejects(
    fetchHlsBytes(base, {
      maxBytes: 5,
      fetchImpl: async () =>
        new Response('a', { headers: { 'content-length': '100' } }),
    }),
  );
});

test('one session is reserved before await; disk-free cache and capacity remain bounded', async () => {
  const manager = createHlsPuller({
    limits: {
      ...HLS_LIMITS,
      sessions: 1,
      segmentBytes: 4,
      sessionBytes: 6,
      segments: 2,
      pollMs: 100000,
    },
    fetchImpl: async (url) =>
      new Response(url.endsWith('.m3u8') ? playlist : 'abc'),
  });
  const [a, b] = await Promise.all([
    manager.ensure('a', base),
    manager.ensure('a', base),
  ]);
  assert.equal(a, b);
  await assert.rejects(manager.ensure('b', base));
  assert.equal(await manager.waitReady(a), true);
  assert.deepEqual(counts(manager.stats()), { sessions: 1, bytes: 6 });
  const text = await manager.buildPlaylist(a, 'a');
  assert.match(text, /seg_0\.ts\?session=/);
  assert.equal(manager.getSegment('a', 'stale-token', 0), null);
  assert.equal(manager.getSegment('a', a.token, 0).length, 3);
  manager.stop('a', 'stale-token');
  assert.equal(manager.stats().sessions, 1);
  manager.stop('a', a.token);
  assert.deepEqual(counts(manager.stats()), { sessions: 0, bytes: 0 });
  await manager.shutdown();
});

test('shutdown cancels in-flight downloads and late responses cannot refill cache', async () => {
  let observed;
  const manager = createHlsPuller({
    fetchImpl: async (_url, { signal }) => {
      observed = signal;
      return new Promise((resolve, reject) =>
        signal.addEventListener('abort', () => reject(new Error('cancelled')), {
          once: true,
        }),
      );
    },
  });
  const entry = await manager.ensure('a', base);
  await manager.shutdown();
  assert.equal(observed.aborted, true);
  assert.equal(entry.stopping, true);
  assert.deepEqual(counts(manager.stats()), { sessions: 0, bytes: 0 });
  await assert.rejects(manager.ensure('a', base));
});

test('idle cleanup stops all polling without a background sweep', async () => {
  let calls = 0;
  const manager = createHlsPuller({
    limits: { ...HLS_LIMITS, idleMs: 15, pollMs: 100000 },
    fetchImpl: async (url) => {
      calls++;
      return new Response(url.endsWith('.m3u8') ? playlist : 'abc');
    },
  });
  await manager.ensure('a', base);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(counts(manager.stats()), { sessions: 0, bytes: 0 });
  const stoppedCalls = calls;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls, stoppedCalls);
  await manager.shutdown();
});

test('agency sequence rollback creates a monotonic local discontinuity', async () => {
  let current = playlist;
  const manager = createHlsPuller({
    limits: { ...HLS_LIMITS, pollMs: 5, coldStartSegments: 2 },
    fetchImpl: async (url) =>
      new Response(url.endsWith('.m3u8') ? current : 'abc'),
  });
  const entry = await manager.ensure('a', base);
  await manager.waitReady(entry);
  const before = await manager.buildPlaylist(entry, 'a');
  assert.match(before, /seg_0\.ts/);
  current = playlist.replace('SEQUENCE:12', 'SEQUENCE:0');
  await new Promise((r) => setTimeout(r, 30));
  const after = await manager.buildPlaylist(entry, 'a');
  assert.match(
    after,
    /#EXT-X-DISCONTINUITY\n#EXTINF:2\.000,\n\/api\/cctv\/media\/a\/seg_2\.ts/,
  );
  await manager.shutdown();
});

test('upstream discontinuity tags survive the media parser', () => {
  const parsed = parseHlsMedia(
    playlist.replace('a.ts', 'a.ts\n#EXT-X-DISCONTINUITY'),
    base,
  );
  assert.equal(parsed[0].discontinuity, false);
  assert.equal(parsed[1].discontinuity, true);
});

test('a reused agency sequence with changed segment URI cannot remain stale', async () => {
  let current = playlist;
  const manager = createHlsPuller({
    limits: { ...HLS_LIMITS, pollMs: 5, coldStartSegments: 2 },
    fetchImpl: async (url) =>
      new Response(url.endsWith('.m3u8') ? current : 'abc'),
  });
  const entry = await manager.ensure('a', base);
  await manager.waitReady(entry);
  current = playlist.replaceAll('.ts', '.ts?generation=2');
  await new Promise((r) => setTimeout(r, 30));
  assert.match(
    await manager.buildPlaylist(entry, 'a'),
    /#EXT-X-DISCONTINUITY\n#EXTINF:2\.000,\n\/api\/cctv\/media\/a\/seg_2\.ts/,
  );
  await manager.shutdown();
});

test('two consumers share downloads but release and abandoned expiry are independent', async () => {
  let downloads = 0;
  const manager = createHlsPuller({
    limits: {
      ...HLS_LIMITS,
      pollMs: 100000,
      leasesPerSession: 2,
      coldStartSegments: 2,
    },
    fetchImpl: async (url) => {
      downloads++;
      return new Response(url.endsWith('.m3u8') ? playlist : 'abc');
    },
  });
  const [a, b] = await Promise.all([
    manager.ensure('camera', base, 'viewer-a'),
    manager.ensure('camera', base, 'viewer-b'),
  ]);
  assert.equal(a, b);
  await manager.waitReady(a);
  assert.equal(downloads, 3); // One manifest and two segments, not per consumer.
  assert.equal(a.leases.size, 2);
  await assert.rejects(manager.ensure('camera', base, 'viewer-c'));
  manager.release('camera', 'viewer-a');
  assert.equal(manager.stats().sessions, 1);
  assert.equal(manager.getSegment('camera', a.token, 0, 'viewer-a'), null);
  assert.equal(manager.getSegment('camera', a.token, 0, 'viewer-b').length, 3);
  assert.match(
    await manager.buildPlaylist(b, 'camera', 'viewer-b'),
    /lease=viewer-b/,
  );
  manager.release('camera', 'viewer-a'); // Duplicate/late release cannot stop B.
  assert.equal(b.controller.signal.aborted, false);
  manager.release('camera', 'viewer-b');
  assert.equal(b.controller.signal.aborted, true);
  assert.deepEqual(counts(manager.stats()), { sessions: 0, bytes: 0 });
  await manager.shutdown();
});

test('an abandoned consumer expires while a renewed consumer keeps the session', async () => {
  const manager = createHlsPuller({
    limits: { ...HLS_LIMITS, idleMs: 80, pollMs: 100000 },
    fetchImpl: async (url) =>
      new Response(url.endsWith('.m3u8') ? playlist : 'abc'),
  });
  const entry = await manager.ensure('camera', base, 'abandoned');
  await manager.ensure('camera', base, 'active');
  await new Promise((r) => setTimeout(r, 50));
  await manager.ensure('camera', base, 'active');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(entry.leases.has('abandoned'), false);
  assert.equal(entry.leases.has('active'), true);
  assert.equal(entry.controller.signal.aborted, false);
  await manager.shutdown();
});

// Yields to pending I/O callbacks; setImmediate is not part of the fake clock.
const flush = () => new Promise((resolve) => setImmediate(resolve));
const tsBytes = () => Buffer.alloc(188 * 4, 0x47);

/** Advance the fake clock in 50 ms steps until `done()` or `limitMs` passed. */
async function advance(t, done, limitMs) {
  let elapsed = 0;
  while (!done() && elapsed <= limitMs) {
    await flush();
    t.mock.timers.tick(50);
    elapsed += 50;
  }
  await flush();
  return elapsed;
}

test('a starting stream that lists one segment is served as soon as that segment is held', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  // DelDOT, measured 2026-11-21: a stream nobody was watching listed a single
  // 18.1 s segment; the second appeared 6.4 s later. Waiting for two segments
  // turned that start into a 503 after the 12 s limit.
  const deldot = 'https://video.example/live/CAM1.stream/playlist.m3u8';
  const master =
    '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=303225,CODECS="avc1.4d0029",RESOLUTION=800x450\nchunklist_w1.m3u8\n';
  const single =
    '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:19\n#EXT-X-MEDIA-SEQUENCE:57025\n#EXT-X-DISCONTINUITY-SEQUENCE:177\n#EXTINF:18.1,\nmedia_w1_57025.ts\n';
  const manager = createHlsPuller({
    fetchImpl: async (url) => {
      if (url === deldot) return new Response(master);
      if (url.endsWith('/chunklist_w1.m3u8')) return new Response(single);
      if (url.endsWith('/media_w1_57025.ts')) return new Response(tsBytes());
      throw new Error('Unexpected reference ' + url);
    },
  });
  t.after(() => manager.shutdown());
  const entry = await manager.ensure('cam1', deldot, 'viewer');
  let ready;
  manager.waitReady(entry).then((value) => (ready = value));
  const elapsed = await advance(
    t,
    () => ready !== undefined,
    HLS_LIMITS.readyMs + 100,
  );
  assert.equal(ready, true, 'the held segment is playable');
  assert.ok(elapsed < 1000, `served after ${elapsed} ms, not at the limit`);
  const text = await manager.buildPlaylist(entry, 'cam1', 'viewer');
  assert.ok(text, 'a one-segment playlist is built');
  assert.equal(text.match(/#EXTINF:/g).length, 1);
  assert.match(text, /#EXT-X-TARGETDURATION:19\n/);
  assert.match(text, /#EXTINF:18\.100,\n\/api\/cctv\/media\/cam1\/seg_0\.ts/);
});

test('a stream that lists several segments still waits for two before it is served', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  // Statens vegvesen shape, measured 2026-11-21: three segments of 8 to 12 s.
  const norway = 'https://video.example/public/1_1/manifest.m3u8';
  const media =
    '#EXTM3U\n#EXT-X-TARGETDURATION:12\n#EXT-X-MEDIA-SEQUENCE:135486\n' +
    '#EXTINF:12.119167,\nhls_1_orig135486.ts\n#EXTINF:8.079444,\nhls_1_orig135487.ts\n#EXTINF:12.119167,\nhls_1_orig135488.ts\n';
  let releaseSecond;
  const second = new Promise((resolve) => (releaseSecond = resolve));
  const manager = createHlsPuller({
    limits: { ...HLS_LIMITS, coldStartSegments: 2 },
    fetchImpl: async (url) => {
      if (url === norway) return new Response(media);
      if (url.endsWith('135488.ts')) await second;
      return new Response(tsBytes());
    },
  });
  // Open the gate first: if an assertion fails, shutdown must not wait for
  // the held download and hang the run.
  t.after(() => {
    releaseSecond();
    return manager.shutdown();
  });
  const entry = await manager.ensure('no1', norway, 'viewer');
  let ready;
  manager.waitReady(entry).then((value) => (ready = value));
  await advance(t, () => entry.segments.size === 1, 1000);
  await advance(t, () => false, 500);
  assert.equal(entry.segments.size, 1, 'only the first segment is held');
  assert.equal(ready, undefined, 'one of the two newest is not enough');
  assert.equal(await manager.buildPlaylist(entry, 'no1', 'viewer'), null);
  releaseSecond();
  await advance(t, () => ready !== undefined, 1000);
  assert.equal(ready, true);
  const text = await manager.buildPlaylist(entry, 'no1', 'viewer');
  assert.ok(text.match(/#EXTINF:/g).length >= 2);
});

test('a viewer keeps its session across the player wait after a long segment; an abandoned one still ends', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  // Replay of recorded DelDOT NCAM222 segments, 2026-11-21: [6.2 s, 19.8 s].
  // hls.js asks for the next playlist one last-segment duration later
  // (19.8 s). A 15 s lease ended the session first; the rebuilt session
  // numbered its segments from 0 again and the player froze on a still.
  const url = 'https://video.example/live/CAM2.stream/chunklist.m3u8';
  const media =
    '#EXTM3U\n#EXT-X-TARGETDURATION:20\n#EXT-X-MEDIA-SEQUENCE:500\n' +
    '#EXTINF:6.2,\nmedia_500.ts\n#EXTINF:19.8,\nmedia_501.ts\n';
  const manager = createHlsPuller({
    fetchImpl: async (u) =>
      new Response(u.endsWith('.m3u8') ? media : tsBytes()),
  });
  t.after(() => manager.shutdown());
  const entry = await manager.ensure('cam2', url, 'viewer');
  let ready;
  manager.waitReady(entry).then((value) => (ready = value));
  await advance(t, () => ready !== undefined, 1000);
  const first = await manager.buildPlaylist(entry, 'cam2', 'viewer');
  assert.match(first, /#EXT-X-TARGETDURATION:20\n/);
  assert.ok(manager.getSegment('cam2', entry.token, 1, 'viewer'));
  await advance(t, () => false, 19900);
  assert.equal(manager.stats().sessions, 1, 'the session is still running');
  const again = await manager.ensure('cam2', url, 'viewer');
  assert.equal(again.token, entry.token, 'the same session answers');
  assert.match(
    await manager.buildPlaylist(again, 'cam2', 'viewer'),
    /#EXT-X-MEDIA-SEQUENCE:0\n[^]*seg_1\.ts/,
    'numbering continues',
  );
  // Nobody asks again: the lease ends one target duration plus 10 s later.
  const elapsed = await advance(t, () => manager.stats().sessions === 0, 40000);
  assert.equal(manager.stats().sessions, 0, 'an abandoned lease expires');
  assert.ok(elapsed > 29000 && elapsed <= 30100, `ended after ${elapsed} ms`);
  assert.equal(entry.controller.signal.aborted, true);
});

test('a renamed DelDOT chunklist does not serve the same segment twice', async (t) => {
  // Live NCAM230 (review run, 2026-11-21): chunklist_w1223643985.m3u8 answered
  // 403; the master playlist then named chunklist_w650935357.m3u8, whose
  // media_w650935357_64536.ts is media_w1223643985_64536.ts, already held.
  const masterUrl = 'https://video.example/live/CAM3.stream/playlist.m3u8';
  let session = '1223643985';
  let listed = [64535, 64536];
  const downloads = [];
  const manager = createHlsPuller({
    limits: { ...HLS_LIMITS, pollMs: 5 },
    fetchImpl: async (url) => {
      const name = url.split('/').pop();
      if (name === 'playlist.m3u8')
        return new Response(
          `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=303225\nchunklist_w${session}.m3u8\n`,
        );
      if (name.startsWith('chunklist_')) {
        if (name !== `chunklist_w${session}.m3u8`)
          return new Response('', { status: 403 });
        return new Response(
          `#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXT-X-MEDIA-SEQUENCE:${listed[0]}\n` +
            listed
              .map((seq) => `#EXTINF:4.133,\nmedia_w${session}_${seq}.ts\n`)
              .join(''),
        );
      }
      downloads.push(name);
      return new Response(tsBytes());
    },
  });
  t.after(() => manager.shutdown());
  const entry = await manager.ensure('cam3', masterUrl, 'viewer');
  assert.equal(await manager.waitReady(entry), true);
  session = '650935357';
  listed = [64536, 64537];
  const newest = 'media_w650935357_64537.ts';
  for (let i = 0; i < 100 && !downloads.includes(newest); i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.ok(downloads.includes(newest), 'the renamed listing was followed');
  assert.equal(downloads.includes('media_w650935357_64536.ts'), false);
  const text = await manager.buildPlaylist(entry, 'cam3', 'viewer');
  assert.equal(text.match(/#EXTINF:/g).length, 3);
  assert.doesNotMatch(text, /#EXT-X-DISCONTINUITY\n/);
  // A real rollback under the new name is still a restart.
  listed = [10, 11];
  for (let i = 0; i < 100 && !downloads.includes('media_w650935357_11.ts'); i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.match(
    await manager.buildPlaylist(entry, 'cam3', 'viewer'),
    /#EXT-X-DISCONTINUITY\n#EXTINF:4\.133,\n\/api\/cctv\/media\/cam3\/seg_3\.ts/,
  );
});

// A relay session that starts again for the same camera, while the player
// keeps watching the same playlist address (live DelDOT, 2026-11-21: the page
// went from seg_17 back to seg_2 and hls.js froze). RFC 8216 section 6.2.2:
// the Media Sequence Number and the Discontinuity Sequence Number never go down.
const relayUrl = 'https://video.example/live/CAM9.stream/chunklist.m3u8';

/** An agency listing three 2 s segments from `state.first`; it can fail. */
function agency() {
  const state = { first: 100, failing: false };
  const fetchImpl = async (url) => {
    if (state.failing) return new Response('', { status: 503 });
    if (!url.endsWith('.m3u8')) return new Response(tsBytes());
    const seqs = [state.first, state.first + 1, state.first + 2];
    return new Response(
      `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:${state.first}\n` +
        seqs.map((seq) => `#EXTINF:2,\nmedia_${seq}.ts\n`).join(''),
    );
  };
  return { state, fetchImpl };
}

/** Numbers of a built playlist; 'D3' is seg_3 with a discontinuity tag before it. */
function shape(text) {
  return {
    msn: Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)\n/.exec(text)[1]),
    dsn: Number(/#EXT-X-DISCONTINUITY-SEQUENCE:(\d+)\n/.exec(text)[1]),
    segments: [
      ...text.matchAll(
        /(#EXT-X-DISCONTINUITY\n)?#EXTINF:[^\n]*\n[^\n]*\/seg_(\d+)\.ts\?session=[^&\n]+&lease=[^\n]+/g,
      ),
    ].map((m) => (m[1] ? 'D' : '') + m[2]),
  };
}

/** Puller on the fake clock; each poll is run to its end. */
function relay(t, limits = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const up = agency();
  // These tests are about numbering: three held segments keep the shapes
  // readable. The two-segment cold start is tested on its own below.
  const manager = createHlsPuller({
    fetchImpl: up.fetchImpl,
    limits: { ...HLS_LIMITS, coldStartSegments: 3, ...limits },
  });
  t.after(() => manager.shutdown());
  const start = async (cameraId, url = relayUrl, leaseId = 'viewer') => {
    const entry = await manager.ensure(cameraId, url, leaseId);
    await entry.polling;
    return entry;
  };
  const nextPoll = async (entry) => {
    t.mock.timers.tick(limits.pollMs ?? HLS_LIMITS.pollMs);
    await entry.polling;
  };
  const playlist = async (entry, cameraId = entry.cameraId) =>
    shape(await manager.buildPlaylist(entry, cameraId, 'viewer'));
  const failThreeTimes = async (entry) => {
    up.state.failing = true;
    for (let i = 0; i < 3; i++) await nextPoll(entry);
    up.state.failing = false;
    // The camera is marked unavailable for ten minutes; let the mark run out.
    t.mock.timers.tick(HLS_LIMITS.unavailableFailedMs);
  };
  return { up, manager, start, nextPoll, playlist, failThreeTimes };
}

test('a relay session stopped by three failed polls continues the numbering', async (t) => {
  const { up, manager, start, playlist, failThreeTimes } = relay(t);
  const first = await start('cam');
  const before = await playlist(first);
  assert.deepEqual(before, { msn: 0, dsn: 0, segments: ['0', '1', '2'] });
  await failThreeTimes(first);
  assert.equal(manager.stats().sessions, 0, 'three failures stop the session');
  up.state.first = 103;
  const second = await start('cam');
  assert.notEqual(second.token, first.token, 'a new session');
  const after = await playlist(second);
  // Last old segment seg_2 had discontinuity number 0; the first new one is
  // a new picture (tag) with number 1. MSN 3 > 2, DSN 0 is not below 0.
  assert.deepEqual(after, { msn: 3, dsn: 0, segments: ['D3', '4', '5'] });
  assert.ok(after.msn > 2 && after.dsn >= before.dsn);
  assert.equal(manager.getSegment('cam', first.token, 3, 'viewer'), null);
  assert.ok(manager.getSegment('cam', second.token, 3, 'viewer'));
});

test('a relay session stopped by the last release continues the numbering', async (t) => {
  const { up, manager, start, playlist } = relay(t);
  const first = await start('cam');
  assert.deepEqual(await playlist(first), {
    msn: 0,
    dsn: 0,
    segments: ['0', '1', '2'],
  });
  manager.release('cam', 'viewer');
  assert.equal(manager.stats().sessions, 0);
  up.state.first = 101; // The agency moved on by one segment.
  const second = await start('cam');
  assert.deepEqual(await playlist(second), {
    msn: 3,
    dsn: 0,
    segments: ['D3', '4', '5'],
  });
  assert.equal(manager.getSegment('cam', second.token, 2, 'viewer'), null);
});

test('a relay session restarted for a changed camera URL continues the numbering', async (t) => {
  const { manager, start, playlist } = relay(t);
  const first = await start('cam');
  assert.deepEqual((await playlist(first)).segments, ['0', '1', '2']);
  const moved = 'https://video.example/live/CAM9b.stream/chunklist.m3u8';
  const second = await start('cam', moved);
  assert.notEqual(second.token, first.token);
  assert.equal(first.stopping, true, 'the old session stopped');
  assert.deepEqual(await playlist(second), {
    msn: 3,
    dsn: 0,
    segments: ['D3', '4', '5'],
  });
  assert.equal(manager.stats().sessions, 1);
});

test('two relay restarts in a row keep counting, one discontinuity each', async (t) => {
  const { up, manager, start, playlist, failThreeTimes } = relay(t);
  const first = await start('cam');
  assert.deepEqual(await playlist(first), {
    msn: 0,
    dsn: 0,
    segments: ['0', '1', '2'],
  });
  await failThreeTimes(first);
  up.state.first = 103;
  const second = await start('cam');
  assert.deepEqual(await playlist(second), {
    msn: 3,
    dsn: 0,
    segments: ['D3', '4', '5'],
  });
  manager.release('cam', 'viewer');
  up.state.first = 106;
  const third = await start('cam');
  // seg_5 had discontinuity number 1 (0 + the tag before seg_3); seg_6 has 2.
  assert.deepEqual(await playlist(third), {
    msn: 6,
    dsn: 1,
    segments: ['D6', '7', '8'],
  });
});

test('discontinuities the agency caused still add up across a relay restart', async (t) => {
  // Held: the agency's own restart is still in the playlist when the relay stops.
  {
    const { up, manager, start, nextPoll, playlist } = relay(t, {
      segments: 4,
    });
    const first = await start('held');
    up.state.first = 5; // The agency numbers from 5 again: a restart.
    await nextPoll(first);
    // Four held; three 2 s segments cover 3 x TD, so seg_2 is not listed.
    assert.deepEqual(await playlist(first), {
      msn: 3,
      dsn: 0,
      segments: ['D3', '4', '5'],
    });
    manager.release('held', 'viewer');
    up.state.first = 8;
    const second = await start('held');
    // seg_5 had number 1; seg_6 has 2 = DSN 1 plus its own tag.
    assert.deepEqual(await playlist(second), {
      msn: 6,
      dsn: 1,
      segments: ['D6', '7', '8'],
    });
    await manager.shutdown();
    t.mock.timers.reset();
  }
  // Evicted: the agency's restart already left the playlist.
  {
    const { up, manager, start, nextPoll, playlist, failThreeTimes } = relay(
      t,
      { segments: 4 },
    );
    const first = await start('evicted');
    up.state.first = 5;
    await nextPoll(first);
    up.state.first = 6;
    await nextPoll(first);
    up.state.first = 7;
    await nextPoll(first);
    assert.deepEqual(await playlist(first), {
      msn: 5,
      dsn: 1,
      segments: ['5', '6', '7'],
    });
    await failThreeTimes(first);
    assert.equal(manager.stats().sessions, 0);
    up.state.first = 20;
    const second = await start('evicted');
    assert.deepEqual(await playlist(second), {
      msn: 8,
      dsn: 1,
      segments: ['D8', '9', '10'],
    });
  }
});

test('a first relay session still starts at 0 without a discontinuity', async (t) => {
  const { manager, start, playlist } = relay(t);
  const first = await start('cam');
  const text = await manager.buildPlaylist(first, 'cam', 'viewer');
  assert.doesNotMatch(text, /#EXT-X-DISCONTINUITY\n/);
  assert.deepEqual(shape(text), { msn: 0, dsn: 0, segments: ['0', '1', '2'] });
  manager.release('cam', 'viewer');
  // Another camera does not inherit the stopped camera's numbering.
  const other = await start('other');
  assert.deepEqual(await playlist(other), {
    msn: 0,
    dsn: 0,
    segments: ['0', '1', '2'],
  });
  // A session that never numbered a segment leaves nothing to continue.
  manager.release('other', 'viewer');
  const never = createHlsPuller({
    fetchImpl: async () => new Response('', { status: 503 }),
  });
  t.after(() => never.shutdown());
  await never.ensure('empty', relayUrl, 'viewer');
  never.release('empty', 'viewer');
  assert.equal(never.remembered(), 0);
});

test('the relay remembers at most `remembered` stopped cameras, oldest forgotten first', async (t) => {
  assert.equal(HLS_LIMITS.remembered, 64);
  const { manager, start, playlist } = relay(t, {
    remembered: 3,
    sessions: 10,
    sessionsPerOrigin: 10,
  });
  for (let i = 0; i < 10; i++) {
    await start(`c${i}`);
    manager.release(`c${i}`, 'viewer');
    assert.ok(manager.remembered() <= 3, `held ${manager.remembered()}`);
  }
  assert.equal(manager.remembered(), 3);
  const entries = [];
  for (let i = 0; i < 10; i++) entries.push(await start(`c${i}`));
  const continued = [];
  for (const entry of entries)
    if ((await playlist(entry)).msn > 0) continued.push(entry.cameraId);
  assert.deepEqual(continued, ['c7', 'c8', 'c9']);
  assert.equal((await playlist(entries[0])).segments[0], '0');
});

test('with the default limit the 65th stopped camera pushes out the first', async (t) => {
  const { manager, start, playlist } = relay(t);
  for (let i = 0; i <= HLS_LIMITS.remembered; i++) {
    await start(`c${i}`);
    manager.release(`c${i}`, 'viewer');
  }
  assert.equal(manager.remembered(), HLS_LIMITS.remembered);
  const oldest = await start('c0');
  assert.deepEqual((await playlist(oldest)).segments, ['0', '1', '2']);
  manager.release('c0', 'viewer');
  const kept = await start('c2');
  assert.deepEqual((await playlist(kept)).segments, ['D3', '4', '5']);
});

test('shutdown forgets every remembered camera', async (t) => {
  const { manager, start } = relay(t);
  await start('a');
  manager.release('a', 'viewer');
  await start('b');
  assert.equal(manager.remembered(), 1);
  await manager.shutdown();
  assert.equal(manager.remembered(), 0);
});

test('a relay session stopped by the agency is logged once, a release is not', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const { manager, start, nextPoll, failThreeTimes, up } = relay(t);
  const first = await start('deldot-ncam9');
  manager.release('deldot-ncam9', 'viewer');
  assert.equal(warn.mock.callCount(), 0, 'a viewer leaving is not logged');
  const second = await start('deldot-ncam9');
  await failThreeTimes(second);
  up.state.failing = true;
  await nextPoll(second); // Nothing polls any more; nothing more is logged.
  await manager.shutdown();
  assert.equal(warn.mock.callCount(), 1);
  const line = warn.mock.calls[0].arguments.join(' ');
  assert.match(line, /^\[CCTV[^\]]*\] .*deldot-ncam9/);
  assert.doesNotMatch(line, /video\.example|https?:|session|lease/);
  assert.ok(!line.includes(second.token) && !line.includes(first.token));
});

test('a viewer leaving during a third failing poll is not logged as a source failure', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const up = agency();
  let hang = false;
  const fetchImpl = (url, options) =>
    hang
      ? new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort', () =>
            reject(options.signal.reason ?? new Error('aborted')),
          );
        })
      : up.fetchImpl(url, options);
  const manager = createHlsPuller({ fetchImpl, limits: HLS_LIMITS });
  t.after(() => manager.shutdown());
  const entry = await manager.ensure('deldot-ncam9', relayUrl, 'viewer');
  await entry.polling;
  up.state.failing = true;
  for (let i = 0; i < 2; i++) {
    t.mock.timers.tick(HLS_LIMITS.pollMs);
    await entry.polling;
  }
  // The third poll hangs; the viewer leaves while it is in flight.
  hang = true;
  t.mock.timers.tick(HLS_LIMITS.pollMs);
  const third = entry.polling;
  manager.release('deldot-ncam9', 'viewer');
  await third;
  assert.equal(entry.failures, 3, 'the cut-short poll counted as a failure');
  assert.equal(manager.stats().sessions, 0);
  assert.equal(warn.mock.callCount(), 0, 'a viewer leaving is not logged');
});

// ---------------------------------------------------------------------------
// Live edge (2026-11-29): the owner saw video about a minute behind. The relay
// started from everything the agency listed and served everything it held.

/** An agency listing `count` segments from `first`; it can answer `status`. */
function liveAgency(options = {}) {
  const state = {
    first: 1000,
    count: 10,
    td: 6,
    duration: 6,
    status: 200,
    pdtBase: null, // ms of segment `first`'s start, written once at the top
    gets: [],
    playlistAt: [],
    ...options,
  };
  const fetchImpl = async (url) => {
    if (url.endsWith('.m3u8')) {
      state.playlistAt.push(Date.now());
      if (state.status !== 200)
        return new Response('', { status: state.status });
      let text = `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:${state.td}\n#EXT-X-MEDIA-SEQUENCE:${state.first}\n`;
      if (state.pdtBase !== null)
        text += `#EXT-X-PROGRAM-DATE-TIME:${new Date(state.pdtBase).toISOString()}\n`;
      for (let i = 0; i < state.count; i++)
        text += `#EXTINF:${state.duration},\nmedia_${state.first + i}.ts\n`;
      return new Response(text);
    }
    state.gets.push(url.split('/').pop());
    return new Response(tsBytes());
  };
  return { state, fetchImpl };
}

function liveRelay(t, agencyOptions = {}, limits = {}) {
  t.mock.timers.enable({
    apis: ['setTimeout', 'Date'],
    now: 1_764_400_000_000,
  });
  const up = liveAgency(agencyOptions);
  const manager = createHlsPuller({
    fetchImpl: up.fetchImpl,
    limits: { ...HLS_LIMITS, ...limits },
  });
  t.after(() => manager.shutdown());
  const tick = async (entry, ms) => {
    t.mock.timers.tick(ms);
    await entry.polling;
  };
  return { up, manager, tick };
}

const durations = (text) =>
  [...text.matchAll(/#EXTINF:([\d.]+),/g)].map((m) => Number(m[1]));
const servedTd = (text) =>
  Number(/#EXT-X-TARGETDURATION:(\d+)\n/.exec(text)[1]);
const servedMsn = (text) =>
  Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)\n/.exec(text)[1]);

test('a cold start fetches the newest listed segments covering at least 30 s, at most 6, never the older ones', async (t) => {
  // 6 s segments: the five newest cover 30 s.
  const { up, manager, tick } = liveRelay(t);
  const entry = await manager.ensure('cam', relayUrl, 'viewer');
  await entry.polling;
  assert.deepEqual(up.state.gets, [
    'media_1005.ts',
    'media_1006.ts',
    'media_1007.ts',
    'media_1008.ts',
    'media_1009.ts',
  ]);
  assert.equal(await manager.waitReady(entry), true);
  up.state.first = 1001; // one new segment
  await tick(entry, HLS_LIMITS.pollMs);
  assert.deepEqual(up.state.gets.slice(5), ['media_1010.ts']);
  // A restart after the last release is a cold start again.
  manager.release('cam', 'viewer');
  up.state.first = 1005;
  const again = await manager.ensure('cam', relayUrl, 'viewer');
  await again.polling;
  assert.deepEqual(up.state.gets.slice(6), [
    'media_1010.ts',
    'media_1011.ts',
    'media_1012.ts',
    'media_1013.ts',
    'media_1014.ts',
  ]);
  const text = await manager.buildPlaylist(again, 'cam', 'viewer');
  assert.ok(servedMsn(text) >= 3, 'numbering still continues after a restart');
});

test('the segments of one cold start are dated from the newest backwards by their durations', async (t) => {
  const { manager, tick } = liveRelay(t, { td: 6, duration: 6 });
  const readAt = Date.now();
  const entry = await manager.ensure('cam', relayUrl, 'viewer');
  await entry.polling;
  const dates = (text) =>
    [...text.matchAll(/#EXT-X-PROGRAM-DATE-TIME:([^\n]+)\n/g)].map((m) =>
      Date.parse(m[1]),
    );
  const first = dates(await manager.buildPlaylist(entry, 'cam', 'viewer'));
  // Five held, the newest three served (three target durations). The newest
  // ended by the time the agency listed it: it began at the latest 6 s
  // before the list was read, each older one 6 s before that.
  assert.deepEqual(
    first.map((at) => (readAt - at) / 1000),
    [18, 12, 6],
  );
  // A served date never changes on the next poll.
  await tick(entry, HLS_LIMITS.pollMs);
  const again = dates(await manager.buildPlaylist(entry, 'cam', 'viewer'));
  assert.deepEqual(again.slice(0, first.length), first);
});

test('a cold start takes all of a short list (Caltrans 3 x 10 s) and at most 6 short segments', async (t) => {
  for (const [count, duration, expected] of [
    [3, 10, 3],
    [1, 10, 1],
    [10, 2, 6],
    [10, 30, 1],
  ]) {
    const { up, manager } = liveRelay(t, { count, duration, td: duration });
    const entry = await manager.ensure('cam', relayUrl, 'viewer');
    await entry.polling;
    assert.equal(up.state.gets.length, expected, `${count} x ${duration} s`);
    assert.equal(up.state.gets.at(-1), `media_${1000 + count - 1}.ts`);
    await manager.shutdown();
    t.mock.timers.reset();
  }
});

test('the served window is the newest held segments covering three target durations', async (t) => {
  assert.equal(HLS_LIMITS.segments, 6);
  const { up, manager, tick } = liveRelay(t, { td: 2, duration: 2, count: 3 });
  const entry = await manager.ensure('cam', relayUrl, 'viewer');
  await entry.polling;
  let previousMsn = -1;
  for (let i = 1; i <= 8; i++) {
    up.state.first += 1;
    await tick(entry, HLS_LIMITS.pollMs);
    const text = await manager.buildPlaylist(entry, 'cam', 'viewer');
    const listed = durations(text);
    const td = servedTd(text);
    const total = listed.reduce((a, b) => a + b, 0);
    if (entry.segments.size > listed.length) {
      assert.ok(total >= 3 * td, `listed ${total} s < 3 x ${td}`);
      assert.ok(total - listed[0] < 3 * td, 'the oldest listed one is needed');
    }
    assert.ok(servedMsn(text) >= previousMsn, 'MEDIA-SEQUENCE never goes down');
    previousMsn = servedMsn(text);
  }
  assert.equal(entry.segments.size, 6, 'six segments are held, not twelve');
  assert.equal(
    durations(await manager.buildPlaylist(entry, 'cam', 'viewer')).length,
    3,
  );
});

test('the served target duration is the largest seen and never goes down; the window never moves back', async (t) => {
  const { up, manager, tick } = liveRelay(t, { td: 4, duration: 4, count: 4 });
  const entry = await manager.ensure('cam', relayUrl, 'viewer');
  await entry.polling;
  assert.equal(
    servedTd(await manager.buildPlaylist(entry, 'cam', 'viewer')),
    4,
  );
  up.state.td = 6; // the agency raises its own value
  up.state.first += 1;
  await tick(entry, HLS_LIMITS.pollMs);
  const raised = await manager.buildPlaylist(entry, 'cam', 'viewer');
  assert.equal(servedTd(raised), 6);
  const msn = servedMsn(raised);
  up.state.td = 3; // and lowers it again
  up.state.duration = 9.2; // one long segment
  up.state.first += 1;
  await tick(entry, HLS_LIMITS.pollMs);
  assert.equal(
    servedTd(await manager.buildPlaylist(entry, 'cam', 'viewer')),
    10,
  );
  up.state.duration = 2;
  for (let i = 0; i < 8; i++) {
    up.state.first += 1;
    await tick(entry, HLS_LIMITS.pollMs);
    const text = await manager.buildPlaylist(entry, 'cam', 'viewer');
    assert.equal(servedTd(text), 10, 'held after the long segment left');
    assert.ok(servedMsn(text) >= msn);
  }
});

test('every served segment carries PROGRAM-DATE-TIME: arrival minus duration, or the agency value', async (t) => {
  {
    const { manager } = liveRelay(
      t,
      { td: 6, duration: 6 },
      { coldStartSegments: 2 },
    );
    const start = Date.now();
    const entry = await manager.ensure('cam', relayUrl, 'viewer');
    await entry.polling;
    const text = await manager.buildPlaylist(entry, 'cam', 'viewer');
    const lines = text.split('\n');
    const pdts = [];
    lines.forEach((line, i) => {
      if (!line.startsWith('#EXTINF:')) return;
      const tag = lines
        .slice(0, i)
        .reverse()
        .find((l) => !l.startsWith('#EXT-X-DISCONTINUITY'));
      assert.match(
        tag,
        /^#EXT-X-PROGRAM-DATE-TIME:\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/,
      );
      pdts.push(Date.parse(tag.slice(25)));
    });
    assert.equal(pdts.length, 2);
    // A cold start is dated from the newest backwards by the durations.
    assert.deepEqual(pdts, [start - 12000, start - 6000]);
    await manager.shutdown();
    t.mock.timers.reset();
  }
  {
    // An agency clock that agrees with ours: segment 1009 began 6.25 s before
    // the list was read (liveRelay's mock clock: the read and the arrival
    // are both its start).
    const base = 1_764_400_000_000 - 9 * 6000 - 6250;
    const { manager } = liveRelay(
      t,
      { td: 6, duration: 6, pdtBase: base },
      { coldStartSegments: 2 },
    );
    const entry = await manager.ensure('cam', relayUrl, 'viewer');
    await entry.polling;
    const text = await manager.buildPlaylist(entry, 'cam', 'viewer');
    const pdts = [...text.matchAll(/#EXT-X-PROGRAM-DATE-TIME:(\S+)\n/g)].map(
      (m) => m[1],
    );
    // Segments 1008 and 1009: the agency's time carried down its list.
    assert.deepEqual(pdts, [
      new Date(base + 8 * 6000).toISOString(),
      new Date(base + 9 * 6000).toISOString(),
    ]);
    assert.equal(manager.stats().streams[0].agencyProgramDateTime, true);
  }
});

/** The served PROGRAM-DATE-TIMEs, in ms, in order. */
const servedPdts = (text) =>
  [...text.matchAll(/#EXT-X-PROGRAM-DATE-TIME:(\S+)\n/g)].map((m) =>
    Date.parse(m[1]),
  );

test('an agency time is used only when not after the arrival and at most 120 s before the estimate', async (t) => {
  assert.equal(HLS_LIMITS.agencyClockSlackMs, 120_000);
  // Cold start of 2 x 6 s: segment 1008 is estimated at now - 12 s, 1009 at
  // now - 6 s; both arrive now (mock clock). `offset` moves the agency clock.
  const cases = [
    // [agency minus truth, served minus now for 1008 and 1009, label]
    [0, [-12, -6], 'agrees'],
    [-100_000, [-112, -106], '100 s slow: used'],
    [-120_000, [-132, -126], 'exactly 120 s before the estimate: used'],
    [-120_001, [-12, -6], 'just past 120 s slow: the estimate'],
    [6000, [-6, 0], '1009 dated at its arrival: used'],
    [12_001, [-12, -6], 'both after their arrival: the estimate'],
  ];
  for (const [offset, expected, label] of cases) {
    const now = 1_764_400_000_000;
    const { manager } = liveRelay(
      t,
      // Segment k began at now - (1010 - k) * 6 s, on the agency clock
      // shifted by `offset`.
      { td: 6, duration: 6, pdtBase: now - 10 * 6000 + offset },
      { coldStartSegments: 2 },
    );
    const entry = await manager.ensure('cam', relayUrl, 'viewer');
    await entry.polling;
    const pdts = servedPdts(
      await manager.buildPlaylist(entry, 'cam', 'viewer'),
    );
    assert.deepEqual(
      pdts.map((at) => (at - now) / 1000),
      expected,
      label,
    );
    await manager.shutdown();
    t.mock.timers.reset();
  }
});

test('an agency clock one hour slow or five minutes fast is not used: the page is never told 3600 s or 0 s behind', async (t) => {
  // The breaker's relay-sim (2026-11-29): one hour slow gave "shown 3600 s
  // behind", five minutes fast gave 0. The relay's own estimate stands.
  for (const offset of [-3_600_000, 300_000]) {
    const now = 1_764_400_000_000;
    const { up, manager, tick } = liveRelay(
      t,
      { td: 6, duration: 6, pdtBase: now - 10 * 6000 + offset },
      { coldStartSegments: 2 },
    );
    const entry = await manager.ensure('cam', relayUrl, 'viewer');
    await entry.polling;
    // A new segment on the next poll, the agency's time carried along.
    up.state.first += 1;
    up.state.pdtBase += 6000;
    await tick(entry, HLS_LIMITS.pollMs);
    const pdts = servedPdts(
      await manager.buildPlaylist(entry, 'cam', 'viewer'),
    );
    // Cold start: 1008 and 1009 from the newest backwards; 1010 arrived 2 s
    // later and is dated its arrival minus its duration.
    assert.deepEqual(
      pdts.map((at) => (at - now) / 1000),
      [-12, -6, -4],
      String(offset),
    );
    await manager.shutdown();
    t.mock.timers.reset();
  }
});

test('a playlist that answers 404 twice marks the camera unavailable for 90 s, with no slot and no request', async (t) => {
  const { up, manager, tick } = liveRelay(t, { status: 404 });
  const entry = await manager.ensure('caltrans', relayUrl, 'viewer');
  await entry.polling;
  assert.equal(manager.stats().sessions, 1);
  await tick(entry, HLS_LIMITS.pollMs);
  assert.equal(manager.stats().sessions, 0, 'the session ended');
  assert.equal(manager.stats().unavailable, 1);
  assert.equal(manager.unavailable('caltrans'), 90 * 1000);
  const asked = up.state.playlistAt.length;
  t.mock.timers.tick(60 * 1000);
  await assert.rejects(
    manager.ensure('caltrans', relayUrl, 'viewer'),
    (error) => {
      assert.equal(error.code, 'unavailable');
      assert.equal(error.retryAfterMs, 30 * 1000);
      return true;
    },
  );
  assert.equal(up.state.playlistAt.length, asked, 'no upstream request');
  assert.equal(manager.stats().sessions, 0);
  // A stream that hiccuped: 200 again after the short mark, and it plays.
  t.mock.timers.tick(30 * 1000);
  assert.equal(manager.unavailable('caltrans'), 0);
  up.state.status = 200;
  const back = await manager.ensure('caltrans', relayUrl, 'viewer');
  await back.polling;
  assert.equal(await manager.waitReady(back), true);
});

test('a stream that stays not found doubles its mark up to 30 minutes after a handful of probes', async (t) => {
  const { up, manager } = liveRelay(t, { status: 404 });
  const marks = [];
  for (let i = 0; i < 7; i++) {
    const entry = await manager.ensure('cam', relayUrl, 'viewer');
    await entry.polling;
    t.mock.timers.tick(HLS_LIMITS.pollMs);
    await entry.polling;
    const ms = manager.unavailable('cam');
    marks.push(ms / 1000);
    t.mock.timers.tick(ms);
  }
  assert.deepEqual(marks, [90, 180, 360, 720, 1440, 1800, 1800]);
  // Two playlist requests per probe.
  assert.equal(up.state.playlistAt.length, 14);
});

test('three other failures in a row mark for 60 s, doubling to at most 10 minutes; one 404 alone does not', async (t) => {
  const { up, manager } = liveRelay(t, { status: 503 });
  const marks = [];
  for (let i = 0; i < 6; i++) {
    const entry = await manager.ensure('cam', relayUrl, 'viewer');
    await entry.polling;
    for (let k = 0; k < 2; k++) {
      t.mock.timers.tick(HLS_LIMITS.pollMs);
      await entry.polling;
      if (k === 0)
        assert.equal(
          manager.unavailable('cam'),
          0,
          'two failures are not enough',
        );
    }
    assert.equal(manager.stats().sessions, 0);
    const ms = manager.unavailable('cam');
    marks.push(ms / 1000);
    t.mock.timers.tick(ms);
  }
  assert.deepEqual(marks, [60, 120, 240, 480, 600, 600]);
  // A 404 followed by a good answer does not mark anything.
  const other = liveAgency({ status: 404 });
  const second = createHlsPuller({ fetchImpl: other.fetchImpl });
  t.after(() => second.shutdown());
  const e2 = await second.ensure('b', relayUrl, 'viewer');
  await e2.polling;
  other.state.status = 200;
  t.mock.timers.tick(HLS_LIMITS.pollMs);
  await e2.polling;
  assert.equal(second.unavailable('b'), 0);
  assert.equal(await second.waitReady(e2), true);
  assert.equal(up.state.status, 503);
});

test('a delivered segment forgets the marks; one within 5 minutes caps a mark at 90 s', async (t) => {
  const { up, manager } = liveRelay(t, { status: 404 });
  // Two marks: 90 s, then 180 s.
  for (let i = 0; i < 2; i++) {
    const entry = await manager.ensure('cam', relayUrl, 'viewer');
    await entry.polling;
    t.mock.timers.tick(HLS_LIMITS.pollMs);
    await entry.polling;
    t.mock.timers.tick(manager.unavailable('cam'));
  }
  // On air: segments arrive.
  up.state.status = 200;
  const playing = await manager.ensure('cam', relayUrl, 'viewer');
  await playing.polling;
  assert.equal(await manager.waitReady(playing), true);
  // Off again: the count starts over at 90 s, and while the last segment
  // is under 5 minutes old no mark is longer, also after failures.
  up.state.status = 404;
  t.mock.timers.tick(HLS_LIMITS.pollMs);
  await playing.polling;
  t.mock.timers.tick(HLS_LIMITS.pollMs);
  await playing.polling;
  assert.equal(manager.unavailable('cam'), 90 * 1000);
  t.mock.timers.tick(90 * 1000);
  const again = await manager.ensure('cam', relayUrl, 'viewer');
  await again.polling;
  t.mock.timers.tick(HLS_LIMITS.pollMs);
  await again.polling;
  assert.equal(manager.unavailable('cam'), 90 * 1000, 'capped at 90 s');
  // Past 5 minutes since the last segment the mark grows again.
  t.mock.timers.tick(90 * 1000);
  t.mock.timers.tick(5 * 60 * 1000);
  const late = await manager.ensure('cam', relayUrl, 'viewer');
  await late.polling;
  t.mock.timers.tick(HLS_LIMITS.pollMs);
  await late.polling;
  assert.equal(manager.unavailable('cam'), 360 * 1000);
});

test('the playlist poll is a fixed 2 s, as this morning', async (t) => {
  for (const td of [1, 2, 3, 12]) {
    const { up, manager } = liveRelay(t, { td, duration: td, count: 3 });
    const entry = await manager.ensure('cam', relayUrl, 'viewer');
    await entry.polling;
    for (let i = 0; i < 40; i++) {
      t.mock.timers.tick(100);
      await entry.polling;
    }
    const gaps = up.state.playlistAt
      .slice(1)
      .map((at, i) => at - up.state.playlistAt[i]);
    assert.ok(gaps.length >= 1);
    for (const gap of gaps) assert.equal(gap, 2000, `TD ${td}`);
    await manager.shutdown();
    t.mock.timers.reset();
  }
});

test('the pool: 6 sessions by default (1 to 6), 2 per origin; with 4 the viewer may stop the oldest tile', async (t) => {
  assert.equal(hlsSessionsFromEnv(undefined), 6);
  assert.equal(hlsSessionsFromEnv(''), 6);
  assert.equal(hlsSessionsFromEnv('0'), 1);
  assert.equal(hlsSessionsFromEnv('3'), 3);
  assert.equal(hlsSessionsFromEnv('99'), 6);
  assert.equal(hlsSessionsFromEnv('x'), 6);
  assert.equal(HLS_LIMITS.sessionsPerOrigin, 2);
  const { manager } = liveRelay(t, { count: 3 }, { sessions: 4 });
  const at = (host, n) => `https://${host}.example/live/${n}/chunklist.m3u8`;
  const tileA = await manager.ensure('a', at('one', 1), 'tile-a');
  t.mock.timers.tick(10);
  await manager.ensure('b', at('one', 2), 'tile-b');
  await assert.rejects(manager.ensure('c', at('one', 3), 'tile-c'), /origin/);
  t.mock.timers.tick(10);
  await manager.ensure('d', at('two', 1), 'tile-d');
  t.mock.timers.tick(10);
  await manager.ensure('e', at('two', 2), 'tile-e');
  assert.equal(manager.stats().sessions, 4);
  await assert.rejects(
    manager.ensure('f', at('three', 1), 'tile-f'),
    /capacity/,
  );
  // The big viewer stops the least recently touched tile session: 'a'.
  const viewer = await manager.ensure('f', at('three', 1), 'view-f', {
    purpose: 'viewer',
  });
  assert.equal(tileA.stopping, true);
  assert.equal(tileA.leases.size, 0, 'its leases ended with it');
  assert.equal(manager.stats().sessions, 4);
  // Same origin full: the viewer stops a tile of that origin ('b').
  await manager.ensure('g', at('one', 4), 'view-g', { purpose: 'viewer' });
  assert.deepEqual(
    manager
      .stats()
      .streams.map((s) => s.cameraId)
      .sort(),
    ['d', 'e', 'f', 'g'],
  );
  // Viewer sessions are never stopped for anyone; a tile stops nothing.
  await manager.ensure('h', at('three', 2), 'view-h', { purpose: 'viewer' });
  await manager.ensure('i', at('four', 1), 'view-i', { purpose: 'viewer' });
  await assert.rejects(
    manager.ensure('j', at('five', 1), 'view-j', { purpose: 'viewer' }),
    /capacity/,
  );
  assert.equal(viewer.stopping, false);
  assert.equal(
    manager.stats().streams.find((s) => s.cameraId === 'f').purpose,
    'viewer',
  );
});

test('stats report each session’s edge lag, target duration and agency time, and the marked count', async (t) => {
  const { manager } = liveRelay(
    t,
    { td: 6, duration: 6 },
    { coldStartSegments: 2 },
  );
  const entry = await manager.ensure('cam', relayUrl, 'viewer');
  await entry.polling;
  t.mock.timers.tick(1500);
  const stats = manager.stats();
  assert.equal(stats.unavailable, 0);
  assert.equal(stats.streams.length, 1);
  const [stream] = stats.streams;
  assert.equal(stream.cameraId, 'cam');
  assert.equal(stream.edgeLagMs, 1500);
  assert.equal(stream.targetDurationS, 6);
  assert.equal(stream.agencyProgramDateTime, false);
  assert.equal(stream.segments, 2);
  assert.equal(stream.purpose, 'tile');
});

test('the media route answers a camera marked unavailable at once: 503, Retry-After, X-CCTV-Video', async (t) => {
  const { cctvProxy } = await import('../../server/providers/cctv.js');
  const camera = {
    id: 'hls-missing',
    name: 'HLS fixture',
    lat: 38.5,
    lon: -121.5,
    feedType: 'hls',
    url: 'https://video.upstream.invalid/live/missing/playlist.m3u8',
  };
  const saved = {};
  for (const [name, value] of [
    ['CCTV_SOURCES_JSON', JSON.stringify([camera])],
    ['CCTV_SOURCES_FILE', 'absent-source-file.json'],
    ['CCTV_FORCE_AUSTIN', '0'],
  ]) {
    saved[name] = process.env[name];
    process.env[name] = value;
  }
  const nativeFetch = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => {
    asked.push(String(url));
    return new Response('', { status: 404 });
  };
  t.after(() => {
    globalThis.fetch = nativeFetch;
    for (const [name, value] of Object.entries(saved))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  });
  let handler;
  cctvProxy().configureServer({
    middlewares: { use: (_r, fn) => (handler = fn) },
  });
  const call = async (path) => {
    const res = { headers: {}, body: '' };
    await new Promise((resolve) => {
      Object.assign(res, {
        writeHead(status, headers) {
          res.statusCode = status;
          Object.assign(res.headers, headers);
        },
        setHeader(name, value) {
          res.headers[name] = value;
        },
        write(chunk) {
          res.body += chunk;
          return true;
        },
        end(chunk) {
          if (chunk) res.body += chunk;
          resolve();
        },
        on() {},
        once() {},
        off() {},
        removeListener() {},
        emit() {},
      });
      handler({ url: path, headers: {}, method: 'GET', on() {} }, res);
    });
    return res;
  };
  const lease = '0b6c3d1e-8f1a-4c2b-9d3e-5f6a7b8c9d0e';
  const path = `/media/${camera.id}?lease=${lease}&purpose=viewer`;
  // Two 404 answers (one poll apart) mark it; the first request learns that.
  const first = await call(path);
  assert.equal(first.statusCode, 503);
  assert.equal(first.headers['X-CCTV-Video'], 'unavailable');
  const playlistAsks = asked.filter((u) => u === camera.url).length;
  assert.equal(playlistAsks, 2);
  const second = await call(path);
  assert.equal(second.statusCode, 503);
  assert.equal(second.headers['X-CCTV-Video'], 'unavailable');
  const retry = Number(second.headers['Retry-After']);
  // The first mark is 90 s (it grows while the stream stays not found).
  assert.ok(retry > 85 && retry <= 90, `Retry-After ${retry}`);
  assert.deepEqual(JSON.parse(second.body), {
    error: 'Live stream unavailable',
    retryAfterS: retry,
  });
  assert.equal(
    asked.filter((u) => u === camera.url).length,
    2,
    'not asked again',
  );
});

// ---------------------------------------------------------------------------
// The relay is a guest too (SPEC 22.14; the breakers' finding of 2026-11-30
// 07:55). With the host timing out, a session that its lease ended after two
// failed polls left no mark, and the next ask started from zero: 0 marks and
// 440 to 932 requests an hour. A camera's failed polls count across its
// sessions now; the relay obeys the operator's pause (an injected gate).

const caltransUrl = (n) =>
  `https://video.caltrans.invalid/D4/cam${n}.stream/playlist.m3u8`;

/** A host that never answers: each request waits for the relay's 10 s timeout. */
function silentHost() {
  const state = { asked: [], inFlight: 0, most: 0 };
  const fetchImpl = (_url, init) => {
    state.asked.push(Date.now());
    state.inFlight += 1;
    state.most = Math.max(state.most, state.inFlight);
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener(
        'abort',
        () => {
          state.inFlight -= 1;
          reject(init.signal.reason ?? new Error('aborted'));
        },
        { once: true },
      );
    });
  };
  return { state, fetchImpl };
}

/** The fake clock moved in 50 ms steps, the event loop drained after each. */
async function runClock(t, ms, step = 50) {
  for (let gone = 0; gone < ms; gone += step) {
    t.mock.timers.tick(step);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/**
 * One camera's player, as the breaker drove it: it asks for the playlist and
 * waits for it (readyMs); after a failed wait it asks again `reaskMs` later,
 * after an unavailable answer at its Retry-After, after a busy one in 5 s.
 */
async function pagePlayer(manager, { cameraId, url, until, reaskMs, pack }) {
  const leaseId = `lease-${cameraId}`;
  while (Date.now() < until) {
    let wait = reaskMs;
    try {
      const entry = await manager.ensure(cameraId, url, leaseId, {
        purpose: 'tile',
        ...(pack ? { pack } : {}),
      });
      if (await manager.waitReady(entry)) wait = 10_000;
    } catch (error) {
      if (error.code === 'unavailable')
        wait = Math.ceil(error.retryAfterMs / 1000) * 1000;
      else if (/capacity/.test(error.message)) wait = 5000;
    }
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

/** `cameras` players against a silent host for one hour on the fake clock. */
async function silentHour(t, { cameras, reaskMs }) {
  const hour = 60 * 60 * 1000;
  t.mock.timers.enable({
    apis: ['setTimeout', 'Date'],
    now: 1_764_400_000_000,
  });
  const host = silentHost();
  const marks = [];
  const manager = createHlsPuller({
    fetchImpl: host.fetchImpl,
    onVerdict: (cameraId, verdict) => {
      if (verdict === 'off') marks.push({ cameraId, at: Date.now() });
    },
  });
  const start = Date.now();
  const players = Array.from({ length: cameras }, (_, i) =>
    pagePlayer(manager, {
      cameraId: `ca-${i + 1}`,
      url: caltransUrl(i + 1),
      until: start + hour,
      reaskMs,
    }),
  );
  // The hour, then long enough for every player to see its last answer.
  await runClock(t, hour + 11 * 60 * 1000);
  await Promise.all(players);
  await manager.shutdown();
  t.mock.timers.reset();
  const inHour = (at) => at < start + hour;
  const marked = marks.filter((m) => inHour(m.at));
  return {
    reaskS: reaskMs / 1000,
    requestsPerHour: host.state.asked.filter(inHour).length,
    marks: marked.length,
    camerasMarked: new Set(marked.map((m) => m.cameraId)).size,
    firstMarkS: marked.length ? (marked[0].at - start) / 1000 : null,
    mostInFlight: host.state.most,
  };
}

test('against a host that times out, a camera is marked whatever the page’s timing: its failed polls count across sessions', async (t) => {
  const results = [];
  for (const reaskS of [1, 2, 4, 8])
    results.push(await silentHour(t, { cameras: 1, reaskMs: reaskS * 1000 }));
  t.diagnostic(`one camera, one hour: ${JSON.stringify(results)}`);
  for (const r of results) {
    assert.ok(r.firstMarkS !== null && r.firstMarkS <= 60, JSON.stringify(r));
    assert.ok(r.marks >= 6, JSON.stringify(r));
    assert.ok(r.requestsPerHour <= 45, JSON.stringify(r));
  }
});

test('twelve cameras of one host that times out: at most 2 in flight, every camera marked, whatever the page’s timing', async (t) => {
  const results = [];
  for (const reaskS of [2, 4, 8])
    results.push(await silentHour(t, { cameras: 12, reaskMs: reaskS * 1000 }));
  t.diagnostic(`twelve cameras, one hour: ${JSON.stringify(results)}`);
  for (const r of results) {
    assert.ok(r.mostInFlight <= 2, JSON.stringify(r));
    assert.equal(r.camerasMarked, 12, JSON.stringify(r));
    // At most the one camera's ladder (about 35 an hour) for each of them.
    assert.ok(r.requestsPerHour <= 12 * 40, JSON.stringify(r));
  }
});

test('a session its lease ended after two failed polls leaves its count: the next session’s first failure marks the camera', async (t) => {
  const { manager, tick } = liveRelay(t, { status: 503 });
  const first = await manager.ensure('cam', relayUrl, 'viewer');
  await first.polling;
  await tick(first, HLS_LIMITS.pollMs);
  assert.equal(manager.unavailable('cam'), 0, 'two failures are not enough');
  manager.release('cam', 'viewer');
  assert.equal(manager.stats().sessions, 0);
  const second = await manager.ensure('cam', relayUrl, 'viewer');
  await second.polling;
  assert.equal(manager.stats().sessions, 0, 'the third failure ended it');
  assert.equal(manager.unavailable('cam'), HLS_LIMITS.unavailableFailedMs);
  // The mark used the count: the next session needs three failures again.
  t.mock.timers.tick(HLS_LIMITS.unavailableFailedMs);
  const third = await manager.ensure('cam', relayUrl, 'viewer');
  await third.polling;
  await tick(third, HLS_LIMITS.pollMs);
  assert.equal(manager.unavailable('cam'), 0);
  assert.equal(manager.stats().sessions, 1);
});

test('a playlist not found once per session still marks the camera on its second 404', async (t) => {
  const { up, manager } = liveRelay(t, { status: 404 });
  const first = await manager.ensure('cam', relayUrl, 'viewer');
  await first.polling;
  manager.release('cam', 'viewer');
  const second = await manager.ensure('cam', relayUrl, 'viewer');
  await second.polling;
  assert.equal(manager.unavailable('cam'), HLS_LIMITS.unavailableNotFoundMs);
  assert.equal(up.state.playlistAt.length, 2);
});

test('a poll cut short by the relay’s own stop is not counted, a delivered segment and five quiet minutes clear the count', async (t) => {
  t.mock.timers.enable({
    apis: ['setTimeout', 'Date'],
    now: 1_764_400_000_000,
  });
  const up = liveAgency({ status: 503 });
  let hang = false;
  const fetchImpl = (url, init) =>
    hang
      ? new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () =>
            reject(init.signal.reason ?? new Error('aborted')),
          );
        })
      : up.fetchImpl(url, init);
  const manager = createHlsPuller({ fetchImpl });
  t.after(() => manager.shutdown());
  const session = async () => {
    const entry = await manager.ensure('cam', relayUrl, 'viewer');
    await entry.polling;
    return entry;
  };
  // One failure, then a poll that hangs until the viewer leaves: one counted.
  const a = await session();
  hang = true;
  t.mock.timers.tick(HLS_LIMITS.pollMs);
  manager.release('cam', 'viewer');
  await a.polling;
  hang = false;
  const b = await session();
  assert.equal(manager.unavailable('cam'), 0, 'two counted, not three');
  manager.release('cam', 'viewer');
  await b.polling;
  // Five minutes later the two old failures are forgotten.
  t.mock.timers.tick(5 * 60 * 1000 + 1);
  const c = await session();
  t.mock.timers.tick(HLS_LIMITS.pollMs);
  await c.polling;
  assert.equal(manager.unavailable('cam'), 0, 'two in this session only');
  manager.release('cam', 'viewer');
  // A delivered segment clears the count.
  up.state.status = 200;
  const d = await session();
  assert.equal(await manager.waitReady(d), true);
  up.state.status = 503;
  t.mock.timers.tick(HLS_LIMITS.pollMs);
  await d.polling;
  manager.release('cam', 'viewer');
  const e = await session();
  assert.equal(manager.unavailable('cam'), 0, 'one before, one now');
  assert.equal(e.failures, 2);
});

test('a camera of a paused operator is refused at once without a request: unavailable, Retry-After the pause’s rest, at most 300 s', async (t) => {
  t.mock.timers.enable({
    apis: ['setTimeout', 'Date'],
    now: 1_764_400_000_000,
  });
  const up = liveAgency();
  const pause = new Map([['caltrans', 120_000]]);
  const asked = [];
  const gate = {
    paused: (pack) => {
      asked.push(pack);
      if (pack === 'broken') throw new Error('census broke');
      return pause.get(pack) ?? false;
    },
    note: () => {},
  };
  const manager = createHlsPuller({ fetchImpl: up.fetchImpl, gate });
  t.after(() => manager.shutdown());
  const refused = (ms) =>
    assert.rejects(
      manager.ensure('ca-1', relayUrl, 'viewer', { pack: 'caltrans' }),
      (error) => {
        assert.equal(error.code, 'unavailable');
        assert.equal(error.retryAfterMs, ms);
        return true;
      },
    );
  await refused(120_000);
  assert.equal(manager.refusal('ca-1', 'caltrans'), 120_000);
  pause.set('caltrans', 20 * 60 * 1000);
  await refused(300_000);
  pause.set('caltrans', true); // paused, the rest not told
  await refused(300_000);
  assert.equal(up.state.playlistAt.length, 0, 'no request to the host');
  assert.equal(manager.stats().sessions, 0);
  assert.equal(manager.unavailable('ca-1'), 0, 'no mark: not the camera');
  // Another operator plays; a camera of no known pack is not asked about;
  // a gate that throws is no pause.
  for (const [id, options] of [
    ['de-1', { pack: 'deldot' }],
    ['x-1', {}],
    ['b-1', { pack: 'broken' }],
  ]) {
    const entry = await manager.ensure(id, relayUrl, 'viewer', options);
    await entry.polling;
    assert.equal(await manager.waitReady(entry), true, id);
    manager.release(id, 'viewer');
  }
  assert.ok(
    asked.every((pack) => typeof pack === 'string'),
    'a camera of no known pack is not asked about',
  );
  // The pause ends: the camera plays again.
  pause.delete('caltrans');
  const back = await manager.ensure('ca-1', relayUrl, 'viewer', {
    pack: 'caltrans',
  });
  await back.polling;
  assert.equal(await manager.waitReady(back), true);
});

test('a session running when its operator is paused stops at its next poll and asks nothing more', async (t) => {
  t.mock.timers.enable({
    apis: ['setTimeout', 'Date'],
    now: 1_764_400_000_000,
  });
  const up = liveAgency();
  let paused = false;
  const offs = [];
  const manager = createHlsPuller({
    fetchImpl: up.fetchImpl,
    gate: { paused: () => paused, note: () => {} },
    onVerdict: (cameraId, verdict) => verdict === 'off' && offs.push(cameraId),
  });
  t.after(() => manager.shutdown());
  const entry = await manager.ensure('ca-1', relayUrl, 'viewer', {
    pack: 'caltrans',
  });
  await entry.polling;
  assert.equal(await manager.waitReady(entry), true);
  const nextPoll = async () => {
    t.mock.timers.tick(HLS_LIMITS.pollMs);
    await entry.polling;
  };
  await nextPoll();
  const requests = () => up.state.playlistAt.length + up.state.gets.length;
  const before = requests();
  paused = true;
  await nextPoll();
  assert.equal(manager.stats().sessions, 0, 'stopped at its next poll');
  assert.equal(requests(), before, 'that poll asked nothing');
  t.mock.timers.tick(10 * 60 * 1000);
  assert.equal(requests(), before, 'nor later');
  assert.deepEqual(offs, [], 'no off verdict for the census');
  assert.equal(manager.unavailable('ca-1'), 0, 'no mark');
});

test('every upstream request of the relay tells the gate how it ended; one cut short by the relay’s own stop does not', async (t) => {
  t.mock.timers.enable({
    apis: ['setTimeout', 'Date'],
    now: 1_764_400_000_000,
  });
  const up = liveAgency();
  let mode = 'ok';
  const abortable = (init, make) =>
    new Promise((resolve, reject) => {
      init.signal.addEventListener(
        'abort',
        () => reject(init.signal.reason ?? new Error('aborted')),
        { once: true },
      );
      if (make) resolve(make());
    });
  const fetchImpl = async (url, init) => {
    const status = (code, headers = {}) =>
      new Response('', { status: code, headers });
    switch (mode) {
      case 'timeout':
        return abortable(init);
      case 'refused':
        throw new TypeError('fetch failed');
      case 'stalled':
        // Headers arrive, the body never does.
        return new Response(
          new ReadableStream({
            start(controller) {
              init.signal.addEventListener('abort', () =>
                controller.error(init.signal.reason),
              );
            },
          }),
        );
      case '503':
        return status(503, { 'Retry-After': '120' });
      case '429':
        return status(429, {
          'Retry-After': new Date(Date.now() + 600_000).toUTCString(),
        });
      case '500':
        return status(500, { 'Retry-After': '30' });
      case '403':
        return status(403);
      case '404':
        return status(404);
      case '401':
        return status(401);
      default:
        return up.fetchImpl(url, init);
    }
  };
  const notes = [];
  const manager = createHlsPuller({
    fetchImpl,
    gate: {
      paused: () => false,
      note: (pack, result) => notes.push({ pack, ...result }),
    },
  });
  t.after(() => manager.shutdown());
  const failure = (retryAfterMs = null) => ({
    pack: 'caltrans',
    failure: true,
    retryAfterMs,
  });
  const answer = { pack: 'caltrans', failure: false, retryAfterMs: null };
  for (const [name, expected] of [
    ['timeout', [failure()]],
    ['refused', [failure()]],
    ['stalled', [failure()]],
    ['503', [failure(120_000)]],
    ['429', [failure(600_000)]],
    ['500', [failure()]],
    ['403', [failure()]],
    ['404', [answer]],
    ['401', [answer]],
    // A playlist and the five segments of a cold start: six answers.
    ['ok', Array(6).fill(answer)],
  ]) {
    mode = name;
    notes.length = 0;
    const entry = await manager.ensure(`c-${name}`, relayUrl, 'viewer', {
      pack: 'caltrans',
    });
    if (name === 'timeout' || name === 'stalled')
      t.mock.timers.tick(HLS_LIMITS.timeoutMs);
    await entry.polling;
    assert.deepEqual(notes, expected, name);
    manager.release(`c-${name}`, 'viewer');
  }
  // A request the viewer's leaving cut short: nothing said about the host.
  mode = 'timeout';
  notes.length = 0;
  const cut = await manager.ensure('c-cut', relayUrl, 'viewer', {
    pack: 'caltrans',
  });
  manager.release('c-cut', 'viewer');
  await cut.polling;
  assert.deepEqual(notes, []);
  // A camera of no known pack: the gate hears nothing.
  mode = '503';
  const loose = await manager.ensure('c-loose', relayUrl, 'viewer');
  await loose.polling;
  assert.deepEqual(notes, []);
});

test('twelve cameras of a host that times out, with a breaker that pauses the operator after six failures: a handful of requests an hour', async (t) => {
  const hour = 60 * 60 * 1000;
  t.mock.timers.enable({
    apis: ['setTimeout', 'Date'],
    now: 1_764_400_000_000,
  });
  // A stand-in for the census's breaker (onAir.js): 6 failures in a row
  // pause the pack 20 min, doubling after each failed try, any answer
  // closes it.
  const breaker = { failures: 0, pauseMs: 0, until: 0, opened: 0 };
  const gate = {
    paused: () => Math.max(0, breaker.until - Date.now()),
    note: (_pack, { failure }) => {
      if (!failure) return Object.assign(breaker, { failures: 0, pauseMs: 0 });
      breaker.failures += 1;
      if (breaker.failures >= 6 && breaker.until <= Date.now()) {
        breaker.pauseMs = Math.min(
          6 * hour,
          breaker.pauseMs * 2 || 20 * 60 * 1000,
        );
        breaker.until = Date.now() + breaker.pauseMs;
        breaker.opened += 1;
      }
    },
  };
  const host = silentHost();
  const manager = createHlsPuller({ fetchImpl: host.fetchImpl, gate });
  const start = Date.now();
  const players = Array.from({ length: 12 }, (_, i) =>
    pagePlayer(manager, {
      cameraId: `ca-${i + 1}`,
      url: caltransUrl(i + 1),
      until: start + hour,
      reaskMs: 4000,
      pack: 'caltrans',
    }),
  );
  await runClock(t, hour + 6 * 60 * 1000, 100);
  await Promise.all(players);
  await manager.shutdown();
  const requests = host.state.asked.filter((at) => at < start + hour).length;
  t.diagnostic(
    `twelve cameras with the pause, one hour: ${JSON.stringify({ requests, pauses: breaker.opened, mostInFlight: host.state.most })}`,
  );
  assert.ok(host.state.most <= 2);
  assert.ok(breaker.opened >= 2);
  assert.ok(requests <= 30, `${requests} requests`);
});
