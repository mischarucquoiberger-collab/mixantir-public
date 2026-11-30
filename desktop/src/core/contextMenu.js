// The right-click menu as data (D17): Electron has none by default, Chrome
// has one. The shell pops it up from the `context-menu` event.
import { isExternalUrlAllowed } from './navigation.js';

function call(actions, id, ...args) {
  return () => {
    const action = actions?.[id];
    if (typeof action === 'function') action(...args);
  };
}

/**
 * The right-click menu for the place that was clicked.
 * Actions used: `open-link-in-browser(url)`, `copy-link(url)`,
 * `inspect-element(x, y)`.
 * @param {object} params Electron's context-menu params
 * @param {Record<string, Function>} [actions]
 * @returns {Array<object>} an Electron menu template; Inspect Element is always last
 */
export function buildContextMenuTemplate(params, actions = {}) {
  const p = params && typeof params === 'object' ? params : {};
  const flags =
    p.editFlags && typeof p.editFlags === 'object' ? p.editFlags : {};
  const groups = [];

  if (p.isEditable === true) {
    groups.push([
      { role: 'cut', enabled: flags.canCut === true },
      { role: 'copy', enabled: flags.canCopy === true },
      { role: 'paste', enabled: flags.canPaste === true },
      { role: 'selectAll', enabled: flags.canSelectAll === true },
    ]);
  } else if (
    typeof p.selectionText === 'string' &&
    p.selectionText.trim() !== ''
  ) {
    groups.push([{ role: 'copy', enabled: flags.canCopy !== false }]);
  }

  if (typeof p.linkURL === 'string' && isExternalUrlAllowed(p.linkURL)) {
    groups.push([
      {
        label: 'Open Link in Browser',
        click: call(actions, 'open-link-in-browser', p.linkURL),
      },
      { label: 'Copy Link', click: call(actions, 'copy-link', p.linkURL) },
    ]);
  }

  const x = Number.isFinite(p.x) ? p.x : 0;
  const y = Number.isFinite(p.y) ? p.y : 0;
  groups.push([
    { label: 'Inspect Element', click: call(actions, 'inspect-element', x, y) },
  ]);

  const template = [];
  for (const group of groups) {
    if (template.length > 0) template.push({ type: 'separator' });
    template.push(...group);
  }
  return template;
}
