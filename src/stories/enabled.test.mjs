// The owner took Stories off the app: with STORIES_ENABLED false nothing
// leads to Stories and its code never starts. Each entry point is pinned.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPinia, setActivePinia } from 'pinia';
import {
  STORIES_ENABLED,
  setStoriesEnabledForTests,
  storiesEnabled,
} from './enabled.js';
import { bootStories, storiesOpener } from './boot.js';
import { useStoriesStore } from '../ui/stores/stories.js';

const source = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('the switch is off, and the test seam goes back to it', () => {
  assert.equal(STORIES_ENABLED, false);
  assert.equal(storiesEnabled(), false);
  setStoriesEnabledForTests(true);
  assert.equal(storiesEnabled(), true);
  setStoriesEnabledForTests(null);
  assert.equal(storiesEnabled(), false);
});

test('switched off, the store offers no Stories (no button, popup or welcome card)', () => {
  setActivePinia(createPinia());
  assert.equal(useStoriesStore().available, false);
});

test('switched off, bootStories starts nothing, even for a story address', async () => {
  setActivePinia(createPinia());
  const store = useStoriesStore();
  history.replaceState(null, '', '/?story=any&stories');
  const added = [];
  const realAdd = globalThis.addEventListener;
  globalThis.addEventListener = (type, ...rest) => {
    added.push(type);
    return realAdd.call(globalThis, type, ...rest);
  };
  let loads = 0;
  try {
    const shell = bootStories({
      viewer: {},
      director: {},
      store,
      loadModules: () => {
        loads += 1;
        return new Promise(() => {});
      },
    });
    assert.equal(store.available, false);
    await shell.open();
    await shell.openStory('any');
    dispatchEvent(new Event('popstate'));
    assert.equal(await shell.load(), null);
    shell.destroy();
  } finally {
    globalThis.addEventListener = realAdd;
    history.replaceState(null, '', '/');
  }
  assert.equal(loads, 0, 'no controller, catalog or thumbnail chunk loads');
  assert.deepEqual(added, [], 'no popstate (or any) listener');
  assert.equal(document.body.classList.contains('stories-mode'), false);
});

test('switched off, a story address loses its Stories parameters without a reload', () => {
  const boot = (options) => {
    setActivePinia(createPinia());
    return bootStories({
      viewer: {},
      director: {},
      store: useStoriesStore(),
      loadModules: () => new Promise(() => {}),
      ...options,
    });
  };
  const state = { kept: 1 };
  try {
    history.replaceState(
      state,
      '',
      '/app?a=1&story=nepal&b=x%20y&stories#v=2&lat=19.85',
    );
    const length = history.length;
    boot();
    assert.equal(location.pathname, '/app');
    assert.equal(location.search, '?a=1&b=x%20y', 'the rest as written');
    assert.equal(location.hash, '#v=2&lat=19.85');
    assert.equal(history.length, length, 'replaced, not a new entry');
    assert.deepEqual(history.state, state);

    history.replaceState(null, '', '/?story=nepal#v=2');
    boot();
    assert.equal(
      `${location.pathname}${location.search}${location.hash}`,
      '/#v=2',
    );

    // Inline in a host page, the address is the host's: left alone.
    history.replaceState(null, '', '/?story=nepal');
    boot({ available: false });
    assert.equal(location.search, '?story=nepal');

    // Switched on, the controller reads the link: left alone.
    setStoriesEnabledForTests(true);
    boot().destroy();
    assert.equal(location.search, '?story=nepal');
  } finally {
    setStoriesEnabledForTests(null);
    history.replaceState(null, '', '/');
  }
});

test("switched off, open_stories has no opener, the app's own included", () => {
  setActivePinia(createPinia());
  const store = useStoriesStore();
  store.available = true;
  assert.equal(
    storiesOpener({ openStories: () => true, store, stories: {} }),
    null,
  );
  assert.equal(storiesOpener({ store, stories: { open: () => true } }), null);
});

test('switched off, a story address does not end the intro early', async () => {
  const { storyLinked } = await import('../intro/hosts/pageRun.js');
  const win = {
    URLSearchParams,
    location: { search: '?story=any&stories' },
  };
  assert.equal(storyLinked(win), false);
  setStoriesEnabledForTests(true);
  try {
    assert.equal(storyLinked(win), true);
  } finally {
    setStoriesEnabledForTests(null);
  }
});

test('switched off, the Stories view is not mounted and the scene panel hides its Stories controls', () => {
  const app = source('standalone/application.js');
  assert.match(app, /storiesEnabled\(\) \? \[\] : \['stories'\]/);
  assert.match(app, /mountApplicationViews\(document, \{ omit: omitViews \}\)/);
  assert.match(app, /createApplication\(\{\n\s+omitViews,/);
  const panels = source('ui/views/LayerPanelsView.vue');
  assert.match(
    panels,
    /<div v-if="storiesOn" class="scene-controls scene-tag-chips"/,
  );
  assert.match(
    panels,
    /<div v-if="storiesOn" class="scene-controls scene-story-controls">/,
  );
  assert.match(panels, /const storiesOn = storiesEnabled\(\);/);
});
