// The radio's element is made with `new Audio()` and never put into the
// document, so its play event reaches no listener of the page. When it
// starts to sound it says so with the window event `gev:app-sound`: the
// opening's song, if it still plays on the web page, gives way to it
// (SPEC 17.2 point 9; src/intro/director.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlayback } from './playback.js';

class FakeAudio extends EventTarget {
  constructor() {
    super();
    this.volume = 1;
    this.muted = false;
    this.src = '';
  }
  pause() {}
  load() {}
  removeAttribute() {}
}

function radio({ volume = 0.8 } = {}) {
  const state = {
    _audio: null,
    _voiceDucked: false,
    _userVolume: volume,
    _playGeneration: 1,
    _audioStationId: 'station',
    _activePlaybackAttempt: { generation: 1, stationId: 'station' },
    _audioState: 'loading',
    _tuningAwaitingStationId: null,
  };
  const parts = {
    presentation: { emitState() {} },
    tuningNoise: { clearRadioTuningNoise() {} },
  };
  const playback = createPlayback({ state, services: {}, parts, source: {} });
  return { state, playback };
}

function withWindowEvents(run) {
  const heard = [];
  const saved = {
    Audio: globalThis.Audio,
    dispatchEvent: globalThis.dispatchEvent,
  };
  globalThis.Audio = FakeAudio;
  globalThis.dispatchEvent = (event) => {
    heard.push(event.type);
    return true;
  };
  try {
    run(heard);
  } finally {
    globalThis.Audio = saved.Audio;
    if (saved.dispatchEvent) globalThis.dispatchEvent = saved.dispatchEvent;
    else delete globalThis.dispatchEvent;
  }
}

test('the radio says gev:app-sound when its stream starts to sound', () => {
  withWindowEvents((heard) => {
    const { state, playback } = radio();
    playback.installAudio();
    state._audio.dispatchEvent(new Event('playing'));
    assert.equal(state._audioState, 'playing');
    assert.deepEqual(heard, ['gev:app-sound']);
  });
});

test('the radio says nothing when it plays at volume 0 or for a stale attempt', () => {
  withWindowEvents((heard) => {
    const silent = radio({ volume: 0 });
    silent.playback.installAudio();
    silent.state._audio.dispatchEvent(new Event('playing'));
    const stale = radio();
    stale.playback.installAudio();
    stale.state._playGeneration = 2;
    stale.state._audio.dispatchEvent(new Event('playing'));
    assert.deepEqual(heard, []);
  });
});
