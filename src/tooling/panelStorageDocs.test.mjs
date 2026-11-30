import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));

// Documentation consistency only: that every storage key a document spells out
// is the key the code writes. Whether deleting one has the effect the document
// claims is not checked here.
const DOCUMENTED_KEYS = [
  ['docs/KNOWN-ISSUES.md', 'godsEyeView.{layout}.panelCollapsed.cctv-panel'],
  ['docs/KNOWN-ISSUES.md', 'godsEyeView.{layout}.panelCollapsed.<panel-id>'],
  ['docs/KNOWN-ISSUES.md', 'godsEyeView.{position}.panelPos.<panel-id>'],
  ['scripts/dev-fresh.sh', 'godsEyeView.{layout}.panelCollapsed.cctv-panel'],
  ['docs/CURRENT-STATE.md', 'godsEyeView.{position}.panelPos.<panel-id>'],
  ['docs/CURRENT-STATE.md', 'godsEyeView.{position}.panelPos.<id>'],
  ['docs/CURRENT-STATE.md', 'godsEyeView.{layout}.panelCollapsed.<panel-id>'],
];

test('documented panel storage keys are the keys the code writes', async () => {
  const source = await readFile(
    path.join(root, 'src/ui/panelPositionControls.js'),
    'utf8',
  );
  const version = (name) => {
    const [, found] =
      source.match(new RegExp(`const ${name} = '([^']+)';`)) || [];
    assert.ok(found, `panelPositionControls.js must declare ${name}`);
    return found;
  };
  const position = version('PANEL_POSITION_STORAGE_VERSION');
  const layout = version('PANEL_LAYOUT_STORAGE_VERSION');

  const seen = new Map();
  for (const [file, shape] of DOCUMENTED_KEYS) {
    if (!seen.has(file))
      seen.set(file, await readFile(path.join(root, file), 'utf8'));
    const expected = shape
      .replace('{position}', position)
      .replace('{layout}', layout);
    assert.ok(
      seen.get(file).includes(expected),
      `${file} must use ${expected}`,
    );
  }

  // A document that still names a superseded version sends the reader to a key
  // nothing writes.
  for (const [file, content] of seen) {
    const stalePositions = [
      ...content.matchAll(/godsEyeView\.(v\d+)\.panelPos/g),
    ]
      .map(([, found]) => found)
      .filter((found) => found !== position);
    assert.deepEqual(
      stalePositions,
      [],
      `${file} names superseded position keys`,
    );
    const staleCollapsed = [
      ...content.matchAll(/godsEyeView\.(v\d+)\.panelCollapsed/g),
    ]
      .map(([, found]) => found)
      .filter((found) => found !== layout);
    assert.deepEqual(
      staleCollapsed,
      [],
      `${file} names superseded collapsed-state keys`,
    );
  }
});

/**
 * One CCTV-like panel on a fake page with a fake localStorage, and the
 * controls that decide its start. Returns the pieces a case reads.
 */
async function panelWorld() {
  const { PanelPositionControls } =
    await import('../ui/panelPositionControls.js');
  const { presentPanelLocally } = await import('../testSupport/panelState.mjs');
  const { readPanelState } = await import('../ui/rail/panelState.js');
  const panels = new Map();
  const panelFor = (id) => {
    if (!panels.has(id)) {
      // Every panel here starts collapsed in its markup, as CCTV does.
      const classes = new Set(['panel-collapsible', 'collapsed']);
      panels.set(id, {
        classes,
        dataset: {},
        classList: {
          contains: (name) => classes.has(name),
          toggle: (name, active) =>
            active ? classes.add(name) : classes.delete(name),
          add: (name) => classes.add(name),
          remove: (name) => classes.delete(name),
        },
      });
    }
    return panels.get(id);
  };
  const store = new Map();
  globalThis.document = { getElementById: (id) => panelFor(id) };
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
  const controls = new PanelPositionControls({
    presentPanel: presentPanelLocally,
    shownPanel: readPanelState,
    layoutRightPanels: () => {},
    syncCctvPanelViewport: () => {},
    showToast: () => {},
  });
  const collapsed = (id) => panelFor(id).classes.has('collapsed');
  return { controls, store, collapsed, panelFor };
}

async function withPanelWorld(ownerStart, run) {
  const { setOwnerStartOnForTests } = await import('../startState.js');
  const saved = {
    document: globalThis.document,
    localStorage: globalThis.localStorage,
  };
  setOwnerStartOnForTests(ownerStart);
  try {
    await run(await panelWorld());
  } finally {
    setOwnerStartOnForTests(null);
    globalThis.document = saved.document;
    globalThis.localStorage = saved.localStorage;
  }
}

test('the documented outcomes hold: default, stored open, stored shut, and a shared view', async () => {
  // The instructions promise two different outcomes; both are exercised here
  // against the code that decides them. These are the outcomes with the
  // owner's start switched off (src/startState.js OWNER_START_ON = false):
  // the stored choices apply as before 2026-11-30.
  const html = await readFile(
    path.join(root, 'src/ui/views/panels/CctvPanel.vue'),
    'utf8',
  );
  assert.match(
    html,
    /<RailPanel id="cctv-panel"[^>]*\bstart-collapsed\b/,
    'the CCTV panel starts collapsed in the markup',
  );

  await withPanelWorld(false, ({ controls, store, collapsed }) => {
    // Nothing stored: the markup default wins, and the panel is collapsed. So
    // deleting the key is a reset, not a way to open the panel.
    controls._restorePanelCollapsedState('cctv-panel');
    assert.equal(collapsed('cctv-panel'), true);

    // The value the documents tell a reader to set.
    store.set('godsEyeView.v6.panelCollapsed.cctv-panel', '0');
    controls._restorePanelCollapsedState('cctv-panel');
    assert.equal(collapsed('cctv-panel'), false);

    // ...and the opposite value keeps it shut, so '0' is doing the work.
    store.set('godsEyeView.v6.panelCollapsed.cctv-panel', '1');
    controls._restorePanelCollapsedState('cctv-panel');
    assert.equal(collapsed('cctv-panel'), true);

    // A view opened from a share link is laid out from the link: the shell
    // restores with allowStored false, and the stored value is not consulted.
    // This is why the console workaround is documented for ordinary loads only.
    store.set('godsEyeView.v6.panelCollapsed.cctv-panel', '0');
    controls._restorePanelCollapsedState('cctv-panel', { allowStored: false });
    assert.equal(
      collapsed('cctv-panel'),
      true,
      'a shared view must ignore the stored open state',
    );
  });
});

test("the owner's start (2026-11-30, OWNER_START_ON true): UTILITIES and CCTV open, DISPLAY collapsed, whatever is stored", async () => {
  const { OWNER_START_ON } = await import('../startState.js');
  assert.equal(OWNER_START_ON, true, "today's app opens on the owner's start");
  // With the switch as it ships (no seam) and forced on: the same outcomes.
  for (const forced of [null, true]) {
    await withPanelWorld(forced, ({ controls, store, collapsed, panelFor }) => {
      // Nothing stored.
      for (const id of ['utilities-panel', 'cctv-panel', 'pp-toggles'])
        controls._restorePanelCollapsedState(id);
      assert.equal(collapsed('utilities-panel'), false, 'UTILITIES open');
      assert.equal(collapsed('cctv-panel'), false, 'CCTV open');
      assert.equal(collapsed('pp-toggles'), true, 'DISPLAY collapsed');
      assert.equal(panelFor('cctv-panel').dataset.collapsedPreference, 'start');

      // A stored choice does not win: shut CCTV and UTILITIES, open DISPLAY.
      store.set('godsEyeView.v6.panelCollapsed.cctv-panel', '1');
      store.set('godsEyeView.v6.panelCollapsed.utilities-panel', '1');
      store.set('godsEyeView.v6.panelCollapsed.pp-toggles', '0');
      for (const id of ['utilities-panel', 'cctv-panel', 'pp-toggles'])
        controls._restorePanelCollapsedState(id);
      assert.equal(collapsed('utilities-panel'), false, 'stored shut loses');
      assert.equal(collapsed('cctv-panel'), false, 'stored shut loses');
      assert.equal(collapsed('pp-toggles'), true, 'stored open loses');

      // A shared view: the shell restores with allowStored false and then
      // applies the link's own panel fields (applicationShell: "Encoded panel
      // fields are applied after all panels exist"), so the link's state is
      // the last word.
      controls._restorePanelCollapsedState('cctv-panel', {
        allowStored: false,
      });
      assert.equal(collapsed('cctv-panel'), false, 'the start opens it first');
      controls._presentPanel(panelFor('cctv-panel'), { collapsed: true });
      assert.equal(
        collapsed('cctv-panel'),
        true,
        "a shared view's own panel state still applies",
      );
    });
  }
});
