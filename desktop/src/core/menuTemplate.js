// The application menu as data (D17, D25, C10, C12). The shell turns the
// template into an Electron menu with Menu.buildFromTemplate; every item
// with a label of its own calls `actions[<id>]`.

/** The menu actions an end-to-end test may request from outside (T12). */
export const EXTERNAL_ACTIONS = Object.freeze([
  'settings',
  'open-link',
  'home',
  'restart-server',
  'why-port',
  'show-server-log',
  'copy-diagnostics',
  // The opening's Stop Music (SPEC 17.2 points 8 and 13): what a click on
  // the item does; a run that has no song left ignores it.
  'stop-music',
]);

const ACTION_FLAG = '--gev-desktop-action=';
const MODES = new Set(['starting', 'owned', 'attached']);
const SEPARATOR = Object.freeze({ type: 'separator' });

/**
 * The action named by `--gev-desktop-action=<id>` on a command line, if it
 * is one of EXTERNAL_ACTIONS.
 * @param {string[]} argv
 * @returns {string|null}
 */
export function parseActionArgument(argv) {
  if (!Array.isArray(argv)) return null;
  for (const arg of argv) {
    if (typeof arg !== 'string' || !arg.startsWith(ACTION_FLAG)) continue;
    const id = arg.slice(ACTION_FLAG.length);
    return EXTERNAL_ACTIONS.includes(id) ? id : null;
  }
  return null;
}

function separator() {
  return { ...SEPARATOR };
}

/**
 * The application menu.
 * @param {{ appName: string, mode: 'starting'|'owned'|'attached', fallbackPort?: number|null, extras?: boolean,
 *   intro?: { video: boolean, sound: boolean, skip?: boolean, covering?: boolean, music?: boolean }|null, actions: Record<string, Function> }} options
 *   fallbackPort: the port in use when it is not the preferred one; extras: T16's two Help items;
 *   intro: the opening's four items below Settings… (SPEC 6, 11 point 18, 17.2 point 8), only when given;
 *   intro.music: a song sounds, so Stop Music is enabled;
 *   intro.covering: the opening's overlay covers the window, so the View
 *   items that act on it are disabled (SPEC 13.3 point 18)
 * @returns {Array<object>} an Electron menu template
 */
export function buildMenuTemplate({
  appName,
  mode,
  fallbackPort = null,
  extras = false,
  intro = null,
  actions = {},
} = {}) {
  const current = MODES.has(mode) ? mode : 'starting';
  const hasPage = current === 'owned' || current === 'attached';
  const owned = current === 'owned';

  const item = (id, label, options = {}) => ({
    id,
    label,
    click: (...args) => {
      const action = actions?.[id];
      if (typeof action === 'function') action(...args);
    },
    ...options,
  });

  const help = [
    item('open-logs-folder', 'Open Logs Folder'),
    item('open-project-folder', 'Open Project Folder'),
    item('open-in-browser', 'Open in Browser', { enabled: hasPage }),
  ];
  if (extras) {
    help.push(
      item('show-server-log', 'Show Server Log', { enabled: owned }),
      item('copy-diagnostics', 'Copy Diagnostics'),
    );
  }
  help.push(
    separator(),
    item('restart-server', 'Restart Server', { enabled: owned }),
  );
  if (Number.isInteger(fallbackPort)) {
    help.push(item('why-port', `Why Port ${fallbackPort}?`));
  }

  // The opening (SPEC 6): two settings that count from the next launch, and
  // Skip Opening, enabled while the video plays. While it is enabled, Esc is
  // its real key equivalent, so the key skips whichever view has the
  // keyboard (the shell also reads it in before-input-event); disabled, it
  // has none, so Escape reaches the page as before (DELTAS, 04:51). The
  // menu is rebuilt when the state changes.
  const skipping = Boolean(intro && intro.skip === true);
  const opening =
    intro && typeof intro === 'object'
      ? [
          item('opening-video', 'Opening Video', {
            type: 'checkbox',
            checked: intro.video !== false,
          }),
          item('opening-sound', 'Opening Sound', {
            type: 'checkbox',
            checked: intro.sound !== false,
          }),
          item('skip-opening', 'Skip Opening', {
            ...(skipping ? { accelerator: 'Escape' } : {}),
            enabled: skipping,
          }),
          // The song after the opening (SPEC 17.2 point 8): enabled while
          // it sounds, no key; it is over until the next load.
          item('stop-music', 'Stop Music', { enabled: intro.music === true }),
        ]
      : [];

  // While the opening's overlay covers the window, Reload, Force Reload,
  // Toggle Developer Tools and the zoom items would act on whichever
  // contents has the keyboard: the overlay (SPEC 13.3 point 18; their keys
  // are swallowed by the shell already). Disabled until it is gone.
  const covered = intro?.covering === true ? { enabled: false } : {};

  return [
    {
      label:
        typeof appName === 'string' && appName !== '' ? appName : 'Mixantir',
      submenu: [
        { role: 'about' },
        separator(),
        item('settings', 'Settings…', {
          accelerator: 'CommandOrControl+,',
          enabled: hasPage,
        }),
        ...opening,
        separator(),
        { role: 'services' },
        separator(),
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        separator(),
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        item('open-link', 'Open Link…', {
          accelerator: 'CommandOrControl+L',
          enabled: hasPage,
        }),
        separator(),
        { role: 'close' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        separator(),
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload', ...covered },
        { role: 'forceReload', ...covered },
        { role: 'toggleDevTools', ...covered },
        separator(),
        { role: 'resetZoom', ...covered },
        { role: 'zoomIn', ...covered },
        // Cmd+= zooms in as in Chrome, without a second visible item.
        {
          role: 'zoomIn',
          accelerator: 'CommandOrControl+=',
          visible: false,
          acceleratorWorksWhenHidden: true,
          ...covered,
        },
        { role: 'zoomOut', ...covered },
        separator(),
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'History',
      submenu: [
        item('home', 'Home', {
          accelerator: 'CommandOrControl+Shift+H',
          enabled: hasPage,
        }),
        separator(),
        item('back', 'Back', {
          accelerator: 'CommandOrControl+[',
          enabled: hasPage,
        }),
        item('forward', 'Forward', {
          accelerator: 'CommandOrControl+]',
          enabled: hasPage,
        }),
      ],
    },
    {
      label: 'Window',
      role: 'window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        separator(),
        { role: 'front' },
      ],
    },
    {
      label: 'Help',
      role: 'help',
      submenu: help,
    },
  ];
}

/**
 * The opening's items as a built menu shows them, as one log line: a test
 * run writes it whenever it changes, so that the end-to-end checks can read
 * the check marks of the real menu (they cannot open it). Works on an
 * Electron Menu (getMenuItemById; an item knows its `menu`) and on anything
 * shaped like it.
 * @param {{ getMenuItemById?: (id: string) => object|null }|null|undefined} menu
 * @returns {string|null} null when the menu has no opening items
 */
export function describeIntroMenu(menu) {
  const get = (id) =>
    typeof menu?.getMenuItemById === 'function'
      ? (menu.getMenuItemById(id) ?? null)
      : null;
  const video = get('opening-video');
  const sound = get('opening-sound');
  if (!video || !sound) return null;
  const skip = get('skip-opening');
  const onOff = (entry) => (entry?.checked === true ? 'on' : 'off');
  // The item above Opening Video in its own submenu (Settings…).
  const siblings = Array.isArray(video.menu?.items) ? video.menu.items : null;
  const at = siblings ? siblings.indexOf(video) : -1;
  const above = at > 0 ? siblings[at - 1]?.label : null;
  const below = typeof above === 'string' && above !== '' ? above : '?';
  // The key equivalent the item really holds (Esc only while enabled).
  // Named `shortcut`: desktop.log masks the value of anything called key.
  const shortcut =
    typeof skip?.accelerator === 'string' && skip.accelerator !== ''
      ? skip.accelerator
      : 'none';
  return (
    `intro menu opening-video=${onOff(video)} opening-sound=${onOff(sound)}` +
    ` skip-opening=${skip?.enabled === true ? 'enabled' : 'disabled'}` +
    ` shortcut=${shortcut} below=${JSON.stringify(below)}`
  );
}

/**
 * One line for desktop.log in a test run: the Stop Music item as the real
 * menu holds it (SPEC 17.2 point 8). Its own line, so that the opening's
 * line keeps its form. Null when the menu has no such item.
 * @param {{ getMenuItemById?: (id: string) => object|null }|null|undefined} menu
 * @returns {string|null}
 */
export function describeMusicMenu(menu) {
  const item =
    typeof menu?.getMenuItemById === 'function'
      ? (menu.getMenuItemById('stop-music') ?? null)
      : null;
  if (!item) return null;
  const siblings = Array.isArray(item.menu?.items) ? item.menu.items : null;
  const at = siblings ? siblings.indexOf(item) : -1;
  const above = at > 0 ? siblings[at - 1]?.label : null;
  const shortcut =
    typeof item.accelerator === 'string' && item.accelerator !== ''
      ? item.accelerator
      : 'none';
  return (
    `intro music-menu stop-music=${item.enabled === true ? 'enabled' : 'disabled'}` +
    ` shortcut=${shortcut} below=${JSON.stringify(typeof above === 'string' && above ? above : '?')}`
  );
}

/** The View roles the opening disables while it covers the window. */
const VIEW_GROUPS = Object.freeze({
  reload: ['reload', 'forcereload'],
  devtools: ['toggledevtools'],
  zoom: ['resetzoom', 'zoomin', 'zoomout'],
});

/**
 * Whether the View items that would act on the opening's overlay are
 * enabled, as one log line (SPEC 13.3 point 18): a test run writes it
 * whenever it changes, so that the end-to-end checks can read the real
 * menu. Each group is `enabled`, `disabled` or `mixed`. Works on an
 * Electron Menu (its `items`, each with `role` and `submenu`; Electron
 * gives the role in lower case) and on anything shaped like it.
 * @param {{ items?: Array<object> }|null|undefined} menu
 * @returns {string|null} null when the menu has no View menu
 */
export function describeViewMenu(menu) {
  const items = Array.isArray(menu?.items) ? menu.items : null;
  const view = items?.find((item) => item?.label === 'View');
  const entries = Array.isArray(view?.submenu?.items)
    ? view.submenu.items
    : null;
  if (!entries) return null;
  const parts = [];
  for (const [name, roles] of Object.entries(VIEW_GROUPS)) {
    const states = new Set(
      entries
        .filter(
          (item) =>
            typeof item?.role === 'string' &&
            roles.includes(item.role.toLowerCase()),
        )
        .map((item) => (item.enabled === false ? 'disabled' : 'enabled')),
    );
    const state =
      states.size === 1 ? [...states][0] : states.size === 0 ? 'none' : 'mixed';
    parts.push(`${name}=${state}`);
  }
  return `intro view-menu ${parts.join(' ')}`;
}

function collect(template, field, out) {
  if (!Array.isArray(template)) return out;
  for (const entry of template) {
    if (!entry || typeof entry !== 'object') continue;
    if (typeof entry[field] === 'string') out.push(entry[field]);
    if (Array.isArray(entry.submenu)) collect(entry.submenu, field, out);
  }
  return out;
}

/**
 * Every accelerator in a template, submenus included.
 * @param {Array<object>} template
 * @returns {string[]}
 */
export function collectAccelerators(template) {
  return collect(template, 'accelerator', []);
}

/**
 * Every role in a template, submenus included.
 * @param {Array<object>} template
 * @returns {string[]}
 */
export function collectRoles(template) {
  return collect(template, 'role', []);
}
