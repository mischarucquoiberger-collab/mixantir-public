// src/layers/cctv/wall.liveOnly.test.mjs — FOLLOW THE SUN's list (SPEC
// 22.5): with LIVE ONLY on every loaded camera except the browser-overlay
// ones is a world-sample candidate; with it off only stills are, as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createWall } from './wall.js';

function sampleIds(liveOnly) {
  const cameras = [
    { id: 'video', provider: 'A', lat: 37, lon: -122, feedType: 'hls' },
    { id: 'mjpeg', provider: 'B', lat: 25, lon: 121, feedType: 'mjpeg' },
    { id: 'still', provider: 'C', lat: 51, lon: 0, feedType: 'jpg' },
    {
      id: 'overlay',
      provider: 'D',
      lat: 46,
      lon: -71,
      feedType: 'hls',
      sourceKind: 'quebec-page',
    },
  ];
  const state = {
    _enabled: true,
    _records: cameras.map((camera) => ({ camera })),
  };
  if (liveOnly !== undefined) state._liveOnly = liveOnly;
  const parts = {
    model: {
      isVideoFeedCamera: (c) => c.feedType === 'hls',
      isBrowserOverlayCamera: (c) =>
        String(c.sourceKind || '').startsWith('quebec-'),
    },
  };
  const wall = createWall({ state, parts, source: {} }, { documentRef: null });
  const { tiles, bench } = wall.worldSample({
    nowMs: Date.UTC(2026, 5, 21, 12),
  });
  return [...tiles, ...bench].map((pick) => pick.id).sort();
}

test('live mode: every loaded camera but the overlay ones is a candidate', () => {
  assert.deepEqual(sampleIds(true), ['mjpeg', 'still', 'video']);
});

test('mode off or unknown: stills only, as before', () => {
  assert.deepEqual(sampleIds(false), ['mjpeg', 'still']);
  assert.deepEqual(sampleIds(undefined), ['mjpeg', 'still']);
});
