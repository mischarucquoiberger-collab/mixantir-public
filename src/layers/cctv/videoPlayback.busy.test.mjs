// src/layers/cctv/videoPlayback.busy.test.mjs — the live wall's opt-in
// (SPEC 22.5): a relay answering 503 with X-CCTV-Video: busy ends the
// session with 'busy' only when the caller asked; the big viewer is as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attachCctvVideo,
  relayBusy,
  relayUnavailable,
} from './videoPlayback.js';

const busyData = (marker = 'busy') => ({
  fatal: true,
  type: 'networkError',
  response: { code: 503 },
  networkDetails: {
    getResponseHeader: (name) =>
      ({ 'X-CCTV-Video': marker, 'Retry-After': '5' })[name] ?? null,
  },
});

test('relayBusy reads the busy answer and its wait; relayUnavailable does not', () => {
  assert.deepEqual(relayBusy(busyData()), { retryAfterMs: 5000 });
  assert.equal(relayUnavailable(busyData()), null);
  assert.equal(relayBusy(busyData('unavailable')), null);
  assert.equal(relayBusy({ response: { code: 502 } }), null);
});

async function session(options) {
  let instance = null;
  class Hls {
    static isSupported() {
      return true;
    }
    static Events = { ERROR: 'hlsError' };
    static ErrorTypes = {
      MEDIA_ERROR: 'mediaError',
      NETWORK_ERROR: 'networkError',
    };
    constructor(config) {
      instance = this;
      this.config = config;
    }
    on(event, handler) {
      if (event === Hls.Events.ERROR) this.handler = handler;
    }
    attachMedia() {}
    loadSource() {}
    destroy() {}
  }
  const video = new EventTarget();
  Object.assign(video, {
    pause() {},
    load() {},
    removeAttribute() {},
    play: () => Promise.resolve(),
    canPlayType: () => '',
  });
  const failures = [];
  const playback = attachCctvVideo(video, '/api/cctv/media/c', 'hls', {
    loadHls: async () => ({ default: Hls }),
    onFailure: (reason, detail) => failures.push([reason, detail]),
    fetchImpl: () => Promise.resolve(),
    isHidden: () => false,
    ...options,
  });
  await playback.ready;
  instance.handler('hlsError', busyData());
  playback.dispose();
  return failures;
}

test('with reportBusy a busy answer ends the session with busy', async () => {
  assert.deepEqual(await session({ reportBusy: true }), [
    ['busy', { retryAfterMs: 5000 }],
  ]);
});

test('without reportBusy a busy answer is handled as before (no busy failure)', async () => {
  const failures = await session({});
  assert.ok(failures.every(([reason]) => reason !== 'busy'));
});
