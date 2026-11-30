// A narrow window (the phone layout, up to 720 px): a layout pass that has
// nothing to change writes nothing. The panel layout controller watches the
// stacks' classes and lays them out again on every change, and the world
// overlay redraws the globe for every change of its chrome; a pass that
// rewrote the same classes every time kept both going at the display's
// rate, so the globe never came to rest (found because the opening's wait
// for the globe to settle ran into its limit in windows that narrow).
import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { layoutLeftPanelRail, layoutRightPanelRail } from './panelRails.js';

function narrowRail(side) {
  document.body.replaceChildren();
  const stack = document.createElement(side === 'left' ? 'div' : 'aside');
  stack.className = 'ui-scroll';
  for (const id of ['first', 'second']) {
    const panel = document.createElement('section');
    panel.id = id;
    panel.setAttribute('data-panel-id', id);
    stack.appendChild(panel);
  }
  document.body.appendChild(stack);
  const windowRef = {
    innerHeight: 844,
    matchMedia: () => ({ matches: true }),
    getComputedStyle: (element) => window.getComputedStyle(element),
  };
  const options = {
    stack,
    obstacles: [],
    windowRef,
    hud: { visible: true, variant: 'tactical' },
    preferredPanelId: null,
    onCollapse: () => {},
    onRetry: () => {},
    onAligned: () => {},
    collapsedHeights: new Map(),
    leftStack: null,
    displayPanel: null,
    readDisplayScrollTop: () => 0,
    documentRef: document,
  };
  const run = () =>
    (side === 'left' ? layoutLeftPanelRail : layoutRightPanelRail)(options);
  return { stack, run };
}

for (const side of ['left', 'right']) {
  test(`${side} rail in a narrow window: a pass with nothing to change writes no attribute`, async () => {
    const { stack, run } = narrowRail(side);
    const desktop =
      side === 'left'
        ? ['layout-focus', 'layout-tail', 'layout-exclusive']
        : ['layout-focus', 'layout-exclusive'];
    stack.classList.add(...desktop);
    run();
    assert.equal(stack.dataset.layoutMode, 'mobile');
    for (const name of desktop)
      assert.equal(stack.classList.contains(name), false, name);
    assert.equal(stack.classList.contains('ui-scroll'), true);
    const records = [];
    const observer = new MutationObserver((list) => records.push(...list));
    observer.observe(stack, { attributes: true, subtree: true });
    run();
    run();
    await new Promise((resolve) => setTimeout(resolve, 0));
    observer.disconnect();
    assert.deepEqual(
      records.map(
        (r) => `${r.target.id || r.target.localName}:${r.attributeName}`,
      ),
      [],
      'nothing to rest on otherwise',
    );
  });
}
