// The phone shell and the talk (SPEC 26.5.14): the choice between his talk
// and the old bar follows the shell's own media query at the start, at the
// mark and live, both ways, and there is never a state with neither.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';
import { startJarvis } from './start.js';
import { JARVIS_TIMES } from './timeline.js';
import { MOBILE_SHELL_MEDIA_QUERY } from '../ui/mobileShell.js';
import { useJarvisStore } from '../ui/stores/jarvis.js';
import {
  fakeClock,
  fakeOrb,
  fakeVoice,
  flush,
} from '../testSupport/jarvisFakes.mjs';

const STATUS = {
  enabled: true,
  voice: { engine: 'none', note: 'key not set' },
  listen: { ready: false, note: 'key not set' },
};

/** The shell's media query, set by the test. */
function fakeMedia(matches) {
  const fns = new Set();
  return {
    matches,
    asked: [],
    addEventListener: (type, fn) => type === 'change' && fns.add(fn),
    removeEventListener: (type, fn) => fns.delete(fn),
    set(next) {
      this.matches = next;
      for (const fn of [...fns]) fn({ matches: next });
    },
    listeners: () => fns.size,
  };
}

function setup(t, { phone = false } = {}) {
  document.body.replaceChildren();
  document.body.className = '';
  const loading = document.createElement('div');
  loading.id = 'loading-screen';
  loading.className = 'hidden';
  const slot = document.createElement('button');
  slot.id = 'jarvis-dock-button';
  document.body.append(loading, slot);
  setActivePinia(createPinia());
  const store = useJarvisStore();
  const clock = fakeClock();
  const media = fakeMedia(phone);
  const realMatch = window.matchMedia;
  window.matchMedia = (query) => {
    media.asked.push(query);
    return query === MOBILE_SHELL_MEDIA_QUERY
      ? media
      : { matches: false, addEventListener() {}, removeEventListener() {} };
  };
  // What JarvisDock.vue renders while the bar is gone: the talk's root.
  const renderRoot = () => {
    const want = store.on && ['pending', 'mounted'].includes(store.talk);
    const root = document.getElementById('jarvis-talk');
    if (want && !root) {
      const el = document.createElement('section');
      el.id = 'jarvis-talk';
      document.body.append(el);
    } else if (!want && root) root.remove();
  };
  const offRender = store.$subscribe(renderRoot, { flush: 'sync' });
  const fieldless = [];
  const omnibar = {
    setFieldless: (on) => fieldless.push(on),
    detachLine: () => fieldless.push('detach'),
  };
  let depsMade = 0;
  const mounts = [];
  const mountTalk = (options) => {
    const talk = {
      options,
      disposed: 0,
      stopped: 0,
      said: false,
      conversation: { stop: () => talk.stopped++ },
      greetingShown: () => talk.said,
      dispose: () => talk.disposed++,
      state: () => ({ open: false }),
    };
    mounts.push(talk);
    return talk;
  };
  let entrances = 0;
  const handle = startJarvis({
    window,
    document,
    store,
    createOrb: () => fakeOrb(),
    createVoice: () => fakeVoice(clock),
    fetch: async (url) => ({
      ok: url === '/api/jarvis/status',
      status: url === '/api/jarvis/status' ? 200 : 404,
      json: async () => (url === '/api/jarvis/status' ? STATUS : {}),
    }),
    settings: () => ({ jarvis: true }),
    clock,
    mountTalk,
    talk: () => {
      depsMade++;
      return { face: {}, omnibar, controls: () => null, t: (s) => s };
    },
    entranceImpl: () => {
      entrances++;
      return {
        run: async () => {
          store.setPhase('docked');
          return 'done';
        },
        skip() {},
        state: () => 'done',
        dispose() {},
      };
    },
  });
  t.after(() => {
    handle.dispose();
    offRender();
    window.matchMedia = realMatch;
  });
  const toMark = async () => {
    await flush();
    await clock.advance(JARVIS_TIMES.markMs + 100);
    await flush();
    await clock.advance(1100);
    await flush();
  };
  return {
    store,
    clock,
    media,
    fieldless,
    mounts,
    handle,
    toMark,
    deps: () => depsMade,
    entrances: () => entrances,
  };
}

test('the phone shell at the start: the talk is never mounted, the old bar is whole', async (t) => {
  const s = setup(t, { phone: true });
  assert.ok(s.media.asked.includes(MOBILE_SHELL_MEDIA_QUERY));
  assert.equal(s.store.talk, 'none');
  assert.deepEqual(s.fieldless, [], 'the bar is never made fieldless');
  await s.toMark();
  assert.equal(s.store.phase, 'docked');
  assert.equal(s.mounts.length, 0, 'no talk on the phone shell');
  assert.equal(s.store.talk, 'none');
  assert.equal(s.store.barGone, false);
});

test('the phone shell decided again at the mark (narrowed before it)', async (t) => {
  const s = setup(t);
  assert.equal(s.store.talk, 'pending');
  s.media.matches = true; // no change event: the mark reads it itself
  await s.toMark();
  assert.equal(s.mounts.length, 0);
  assert.equal(s.store.talk, 'none');
  assert.equal(s.fieldless.at(-1), false, 'the old bar is given back');
});

test('crossing 720 px while the app runs: the talk goes and comes back, never neither', async (t) => {
  const s = setup(t);
  await s.toMark();
  assert.equal(s.mounts.length, 1);
  assert.equal(s.store.talk, 'mounted');
  assert.equal(s.entrances(), 1);
  s.mounts[0].said = true; // the first talk greeted (or had a turn)

  s.media.set(true);
  assert.equal(s.mounts[0].stopped, 1, 'an answer on its way is stopped');
  assert.equal(s.mounts[0].disposed, 1, 'the talk is unmounted');
  assert.equal(s.store.talk, 'none');
  assert.equal(s.store.barGone, false, 'the old bar is back at once');
  assert.equal(s.fieldless.at(-1), false);
  assert.equal(s.store.expanded, false);

  s.media.set(false);
  assert.equal(s.store.talk, 'pending', 'the bar goes as the talk comes');
  assert.equal(s.fieldless.at(-1), true);
  await s.clock.advance(60);
  await flush();
  assert.equal(s.mounts.length, 2, 'mounted again');
  assert.equal(s.store.talk, 'mounted');
  assert.equal(s.entrances(), 1, 'no second entrance');
  assert.equal(s.mounts[1].options.greetingShown(), true, 'no second greeting');
  assert.equal(s.store.phase, 'docked');
});

test('the phone shell at the start, then the desktop layout before the mark: the mark mounts the talk', async (t) => {
  const s = setup(t, { phone: true });
  s.media.set(false);
  assert.equal(s.store.talk, 'pending');
  assert.equal(s.deps(), 1);
  await s.toMark();
  assert.equal(s.mounts.length, 1);
  assert.equal(s.store.talk, 'mounted');
  assert.equal(s.mounts[0].options.greetingShown(), false);
});

test('dispose() leaves no listener on the shell media query', async (t) => {
  const s = setup(t);
  assert.equal(s.media.listeners(), 1);
  s.handle.dispose();
  assert.equal(s.media.listeners(), 0);
});
