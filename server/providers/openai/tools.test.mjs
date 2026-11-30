// The tools a voice or chat session is offered follow the page's switches.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as tools from './tools.js';
import { STORIES_ENABLED as PAGE_STORIES_ENABLED } from '../../../src/stories/enabled.js';

const { GEV_REALTIME_TOOLS, offeredTools, realtimeTools } = tools;
const names = (list) => list.map((tool) => tool.name);

test('the server reads the same Stories switch as the page', () => {
  assert.equal(tools.STORIES_ENABLED, PAGE_STORIES_ENABLED);
});

test('every action is described, open_stories included', () => {
  assert.ok(names(GEV_REALTIME_TOOLS).includes('open_stories'));
});

test('Stories switched off: open_stories is never offered', () => {
  assert.equal(PAGE_STORIES_ENABLED, false);
  assert.equal(names(realtimeTools()).includes('open_stories'), false);
  for (const overpass of [false, true])
    assert.equal(
      names(offeredTools(GEV_REALTIME_TOOLS, { overpass })).includes(
        'open_stories',
      ),
      false,
      `overpass ${overpass}`,
    );
  // Nothing else is dropped.
  assert.deepEqual(
    names(offeredTools(GEV_REALTIME_TOOLS, { overpass: true })),
    names(GEV_REALTIME_TOOLS).filter((name) => name !== 'open_stories'),
  );
});

test('Stories switched on: open_stories is offered as before', () => {
  assert.deepEqual(
    names(offeredTools(GEV_REALTIME_TOOLS, { overpass: true, stories: true })),
    names(GEV_REALTIME_TOOLS),
  );
  // osm_query still needs an operator Overpass.
  assert.deepEqual(
    names(offeredTools(GEV_REALTIME_TOOLS, { stories: true })),
    names(GEV_REALTIME_TOOLS).filter((name) => name !== 'osm_query'),
  );
});
