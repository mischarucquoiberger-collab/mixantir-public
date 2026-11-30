import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildContextMenuTemplate } from '../src/core/contextMenu.js';

function recordingActions() {
  const calls = [];
  const actions = {
    'open-link-in-browser': (...args) =>
      calls.push(['open-link-in-browser', ...args]),
    'copy-link': (...args) => calls.push(['copy-link', ...args]),
    'inspect-element': (...args) => calls.push(['inspect-element', ...args]),
  };
  return { actions, calls };
}

function visible(template) {
  return template.filter((item) => item.type !== 'separator');
}

test('context menu for a text field', () => {
  const { actions } = recordingActions();
  const template = buildContextMenuTemplate(
    {
      isEditable: true,
      editFlags: {
        canCut: true,
        canCopy: true,
        canPaste: true,
        canSelectAll: true,
      },
      x: 10,
      y: 20,
    },
    actions,
  );
  const items = visible(template);
  assert.deepEqual(
    items.map((item) => item.role ?? item.label),
    ['cut', 'copy', 'paste', 'selectAll', 'Inspect Element'],
  );
  for (const item of items.slice(0, 4))
    assert.equal(item.enabled, true, item.role);
});

test('the edit items follow editFlags', () => {
  const template = buildContextMenuTemplate(
    {
      isEditable: true,
      editFlags: { canCut: false, canCopy: false, canPaste: true },
    },
    recordingActions().actions,
  );
  const byRole = Object.fromEntries(
    visible(template)
      .filter((item) => item.role)
      .map((item) => [item.role, item.enabled]),
  );
  assert.deepEqual(byRole, {
    cut: false,
    copy: false,
    paste: true,
    selectAll: false,
  });
});

test('context menu for a text selection', () => {
  const template = buildContextMenuTemplate(
    { selectionText: 'Tokyo', editFlags: { canCopy: true } },
    recordingActions().actions,
  );
  assert.deepEqual(
    visible(template).map((item) => item.role ?? item.label),
    ['copy', 'Inspect Element'],
  );
});

test('context menu for a link', () => {
  const { actions, calls } = recordingActions();
  const template = buildContextMenuTemplate(
    { linkURL: 'https://example.com/' },
    actions,
  );
  const labels = visible(template).map((item) => item.label);
  assert.ok(labels.includes('Open Link in Browser'));
  assert.ok(labels.includes('Copy Link'));
  for (const item of visible(template)) item.click?.();
  assert.deepEqual(calls.slice(0, 2), [
    ['open-link-in-browser', 'https://example.com/'],
    ['copy-link', 'https://example.com/'],
  ]);

  const fileLink = buildContextMenuTemplate({ linkURL: 'file:///x' }, actions);
  const fileLabels = visible(fileLink).map((item) => item.label);
  assert.equal(fileLabels.includes('Open Link in Browser'), false);
  assert.equal(fileLabels.includes('Copy Link'), false);
});

test('Inspect Element is always last and gets the click position', () => {
  const { actions, calls } = recordingActions();
  for (const params of [{}, { x: 3, y: 4 }, undefined, null]) {
    const template = buildContextMenuTemplate(params, actions);
    assert.equal(template.at(-1).label, 'Inspect Element');
  }
  const template = buildContextMenuTemplate({ x: 3, y: 4 }, actions);
  assert.equal(template.length, 1);
  template[0].click();
  assert.deepEqual(calls, [['inspect-element', 3, 4]]);
  // No actions at all: still a menu, clicks do nothing.
  buildContextMenuTemplate({ linkURL: 'https://example.com/' }).forEach(
    (item) => item.click?.(),
  );
});
