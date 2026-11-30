import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  EXTERNAL_ACTIONS,
  buildMenuTemplate,
  collectAccelerators,
  collectRoles,
  describeIntroMenu,
  describeMusicMenu,
  describeViewMenu,
  parseActionArgument,
} from '../src/core/menuTemplate.js';

const ACTION_IDS = [
  'settings',
  'open-link',
  'home',
  'back',
  'forward',
  'open-logs-folder',
  'open-project-folder',
  'open-in-browser',
  'show-server-log',
  'copy-diagnostics',
  'restart-server',
  'why-port',
];

function recordingActions() {
  const calls = [];
  const actions = {};
  for (const id of ACTION_IDS) actions[id] = () => calls.push(id);
  return { actions, calls };
}

function build(options = {}) {
  const { actions, calls } = recordingActions();
  const template = buildMenuTemplate({
    appName: 'Mixantir',
    mode: 'owned',
    actions,
    ...options,
  });
  return { template, calls };
}

function submenu(template, label) {
  const menu = template.find((item) => item.label === label);
  assert.ok(menu, `menu ${label}`);
  return menu.submenu;
}

function find(template, label) {
  for (const item of template) {
    if (item.label === label) return item;
    if (Array.isArray(item.submenu)) {
      const found = find(item.submenu, label);
      if (found) return found;
    }
  }
  return null;
}

function labels(items) {
  return items
    .filter((item) => item.type !== 'separator')
    .map((item) => item.label);
}

test('EXTERNAL_ACTIONS is the spec list, frozen', () => {
  assert.deepEqual(
    [...EXTERNAL_ACTIONS],
    [
      'settings',
      'open-link',
      'home',
      'restart-server',
      'why-port',
      'show-server-log',
      'copy-diagnostics',
      // SPEC 17.2 point 13: the end-to-end check of Stop Music asks for it
      // from outside, as for Restart Server (only in a test run).
      'stop-music',
    ],
  );
  assert.ok(Object.isFrozen(EXTERNAL_ACTIONS));
});

test('the menus are in the order of the spec', () => {
  const { template } = build();
  assert.deepEqual(
    template.map((item) => item.label),
    ['Mixantir', 'File', 'Edit', 'View', 'History', 'Window', 'Help'],
  );
  const appMenu = submenu(template, 'Mixantir');
  assert.deepEqual(
    appMenu.map((item) => item.role ?? item.label ?? item.type),
    [
      'about',
      'separator',
      'Settings…',
      'separator',
      'services',
      'separator',
      'hide',
      'hideOthers',
      'unhide',
      'separator',
      'quit',
    ],
  );
  assert.deepEqual(
    submenu(template, 'Edit').map((item) => item.role ?? item.type),
    [
      'undo',
      'redo',
      'separator',
      'cut',
      'copy',
      'paste',
      'pasteAndMatchStyle',
      'delete',
      'selectAll',
    ],
  );
  const view = submenu(template, 'View');
  assert.deepEqual(
    view.map((item) => item.role ?? item.type),
    [
      'reload',
      'forceReload',
      'toggleDevTools',
      'separator',
      'resetZoom',
      'zoomIn',
      'zoomIn',
      'zoomOut',
      'separator',
      'togglefullscreen',
    ],
  );
  const hiddenZoom = view[6];
  assert.equal(hiddenZoom.visible, false);
  assert.equal(hiddenZoom.accelerator, 'CommandOrControl+=');
  assert.deepEqual(
    submenu(template, 'Window').map((item) => item.role ?? item.type),
    ['minimize', 'zoom', 'separator', 'front'],
  );
});

test('the menu has every standard role', () => {
  const roles = collectRoles(build().template);
  for (const role of [
    'about',
    'quit',
    'close',
    'undo',
    'redo',
    'cut',
    'copy',
    'paste',
    'selectAll',
    'reload',
    'forceReload',
    'toggleDevTools',
    'resetZoom',
    'zoomIn',
    'zoomOut',
    'togglefullscreen',
    'minimize',
    'zoom',
    'front',
  ]) {
    assert.ok(roles.includes(role), role);
  }
});

test("the address bar's jobs are in the menu", () => {
  const { template, calls } = build();
  const expected = [
    ['Settings…', 'CommandOrControl+,', 'settings'],
    ['Open Link…', 'CommandOrControl+L', 'open-link'],
    ['Home', 'CommandOrControl+Shift+H', 'home'],
  ];
  for (const [label, accelerator, id] of expected) {
    const item = find(template, label);
    assert.ok(item, label);
    assert.equal(item.accelerator, accelerator);
    assert.equal(item.id, id);
    calls.length = 0;
    item.click();
    assert.deepEqual(calls, [id]);
  }
  assert.equal(submenu(template, 'File').at(-1).role, 'close');
});

test('a click passes Electron arguments through to the action', () => {
  const seen = [];
  const template = buildMenuTemplate({
    appName: 'Mixantir',
    mode: 'owned',
    actions: { home: (...args) => seen.push(args) },
  });
  find(template, 'Home').click('item', 'window', 'event');
  assert.deepEqual(seen, [['item', 'window', 'event']]);
  // A missing action is a no-op, not a crash.
  find(template, 'Settings…').click();
});

test('Help opens the logs and the project', () => {
  let { template, calls } = build();
  const help = submenu(template, 'Help');
  assert.deepEqual(labels(help), [
    'Open Logs Folder',
    'Open Project Folder',
    'Open in Browser',
    'Restart Server',
  ]);
  const ids = {
    'Open Logs Folder': 'open-logs-folder',
    'Open Project Folder': 'open-project-folder',
    'Open in Browser': 'open-in-browser',
    'Restart Server': 'restart-server',
    'Why Port 4174?': 'why-port',
    'Show Server Log': 'show-server-log',
    'Copy Diagnostics': 'copy-diagnostics',
  };
  for (const item of help.filter((entry) => entry.type !== 'separator')) {
    calls.length = 0;
    item.click();
    assert.deepEqual(calls, [ids[item.label]], item.label);
  }

  ({ template, calls } = build({ fallbackPort: 4174 }));
  const withPort = labels(submenu(template, 'Help'));
  assert.equal(withPort.at(-1), 'Why Port 4174?');
  calls.length = 0;
  find(template, 'Why Port 4174?').click();
  assert.deepEqual(calls, ['why-port']);

  ({ template, calls } = build({ extras: true }));
  const extras = submenu(template, 'Help');
  assert.deepEqual(labels(extras), [
    'Open Logs Folder',
    'Open Project Folder',
    'Open in Browser',
    'Show Server Log',
    'Copy Diagnostics',
    'Restart Server',
  ]);
  for (const label of ['Show Server Log', 'Copy Diagnostics']) {
    calls.length = 0;
    find(template, label).click();
    assert.deepEqual(calls, [ids[label]]);
  }
});

test('Restart Server is offered only for a server the app owns', () => {
  assert.equal(
    find(build({ mode: 'owned' }).template, 'Restart Server').enabled,
    true,
  );
  assert.equal(
    find(build({ mode: 'attached' }).template, 'Restart Server').enabled,
    false,
  );
  assert.equal(
    find(build({ mode: 'starting' }).template, 'Restart Server').enabled,
    false,
  );
});

test('Show Server Log is enabled only for a server the app owns', () => {
  for (const [mode, enabled] of [
    ['owned', true],
    ['attached', false],
    ['starting', false],
  ]) {
    const item = find(
      build({ mode, extras: true }).template,
      'Show Server Log',
    );
    assert.equal(item.enabled, enabled, mode);
  }
});

test('page actions wait for a page', () => {
  for (const label of [
    'Settings…',
    'Open Link…',
    'Home',
    'Back',
    'Forward',
    'Open in Browser',
  ]) {
    assert.equal(
      find(build({ mode: 'owned' }).template, label).enabled,
      true,
      label,
    );
    assert.equal(
      find(build({ mode: 'attached' }).template, label).enabled,
      true,
      label,
    );
    assert.equal(
      find(build({ mode: 'starting' }).template, label).enabled,
      false,
      label,
    );
  }
  assert.equal(
    find(build({ mode: 'nonsense' }).template, 'Home').enabled,
    false,
  );
  for (const label of ['Open Logs Folder', 'Open Project Folder']) {
    assert.notEqual(
      find(build({ mode: 'starting' }).template, label).enabled,
      false,
      label,
    );
  }
});

test('History has Back and Forward', () => {
  const history = submenu(build().template, 'History');
  assert.deepEqual(labels(history), ['Home', 'Back', 'Forward']);
  assert.equal(find(history, 'Back').accelerator, 'CommandOrControl+[');
  assert.equal(find(history, 'Forward').accelerator, 'CommandOrControl+]');
});

test("no accelerator can collide with the web app's keys", () => {
  const modifier = /^(CommandOrControl|Command|Cmd|Control|Ctrl|Alt|Option)\+/;
  for (const mode of ['starting', 'owned', 'attached']) {
    const accelerators = collectAccelerators(
      build({ mode, extras: true, fallbackPort: 4174 }).template,
    );
    assert.ok(accelerators.length >= 6);
    for (const accelerator of accelerators) {
      assert.match(accelerator, modifier);
      assert.notEqual(accelerator, 'CommandOrControl+K');
    }
  }
});

test('parseActionArgument', () => {
  assert.equal(
    parseActionArgument(['app', '--gev-desktop-action=settings']),
    'settings',
  );
  assert.equal(
    parseActionArgument(['app', '--gev-desktop-action=open-link', '--x']),
    'open-link',
  );
  assert.equal(parseActionArgument(['app', '--gev-desktop-action=quit']), null);
  assert.equal(parseActionArgument(['app']), null);
  assert.equal(parseActionArgument(undefined), null);
  assert.equal(parseActionArgument(['app', '--gev-desktop-action=']), null);
});

// The opening (SPEC 6, 11 point 18): three items below Settings…, only when
// the shell passes the option.

const strip = (template) => JSON.parse(JSON.stringify(template));

test('without the intro option the template is exactly today’s', () => {
  assert.deepEqual(
    strip(build({ intro: null }).template),
    strip(build().template),
  );
  assert.equal(find(build().template, 'Opening Video'), null);
  assert.equal(find(build().template, 'Skip Opening'), null);
});

test('with the intro option: Opening Video, Opening Sound, Skip Opening, Stop Music below Settings…', () => {
  const calls = [];
  const actions = {
    'opening-video': () => calls.push('opening-video'),
    'opening-sound': () => calls.push('opening-sound'),
    'skip-opening': () => calls.push('skip-opening'),
    'stop-music': () => calls.push('stop-music'),
  };
  const template = buildMenuTemplate({
    appName: 'Mixantir',
    mode: 'owned',
    intro: { video: true, sound: false, skip: true, music: true },
    actions,
  });
  const app = submenu(template, 'Mixantir');
  const at = app.findIndex((item) => item.label === 'Settings…');
  const [video, sound, skip, stop, after] = app.slice(at + 1, at + 6);
  assert.deepEqual(
    [video.label, video.type, video.checked],
    ['Opening Video', 'checkbox', true],
  );
  assert.deepEqual(
    [sound.label, sound.type, sound.checked],
    ['Opening Sound', 'checkbox', false],
  );
  // While the video plays Esc is a real key equivalent (DELTAS, 04:51: it
  // works whichever view has the keyboard; registerAccelerator is ignored
  // on macOS anyway).
  assert.deepEqual(
    [skip.label, skip.accelerator, skip.registerAccelerator, skip.enabled],
    ['Skip Opening', 'Escape', undefined, true],
  );
  // Stop Music (SPEC 17.2 point 8): enabled while a song sounds, no key.
  assert.deepEqual(
    [stop.label, stop.accelerator, stop.enabled],
    ['Stop Music', undefined, true],
  );
  assert.equal(after.type, 'separator');
  video.click();
  sound.click();
  skip.click();
  stop.click();
  assert.deepEqual(calls, [
    'opening-video',
    'opening-sound',
    'skip-opening',
    'stop-music',
  ]);
  // The other menus are untouched.
  const plain = build().template;
  for (const label of ['File', 'Edit', 'View', 'History', 'Window', 'Help'])
    assert.deepEqual(
      strip(submenu(template, label)),
      strip(submenu(plain, label)),
    );
});

test('Skip Opening is enabled only while the video plays', () => {
  for (const skip of [false, undefined]) {
    const template = buildMenuTemplate({
      appName: 'Mixantir',
      mode: 'starting',
      intro: { video: true, sound: true, skip },
    });
    const item = find(template, 'Skip Opening');
    assert.equal(item.enabled, false);
    // Disabled, it holds no key equivalent: Escape reaches the page as
    // before the opening (DELTAS, 04:51).
    assert.equal(item.accelerator, undefined);
    assert.ok(!collectAccelerators(template).includes('Escape'));
  }
});

// A stand-in for an Electron Menu built from a template: getMenuItemById,
// and every item knows the menu it is in (as a MenuItem does).
function builtMenu(template) {
  const wrap = (entries) => {
    const menu = { items: [] };
    for (const entry of entries) {
      const item = { ...entry, menu };
      if (Array.isArray(entry.submenu)) item.submenu = wrap(entry.submenu);
      menu.items.push(item);
    }
    return menu;
  };
  const root = wrap(template);
  const byId = (menu, id) => {
    for (const item of menu.items) {
      if (item.id === id) return item;
      const found = item.submenu ? byId(item.submenu, id) : null;
      if (found) return found;
    }
    return null;
  };
  return { ...root, getMenuItemById: (id) => byId(root, id) };
}

test('Stop Music is enabled only while a song sounds, and has no key', () => {
  for (const music of [false, undefined, 'yes']) {
    const template = buildMenuTemplate({
      appName: 'Mixantir',
      mode: 'owned',
      intro: { video: false, sound: true, music },
    });
    const item = find(template, 'Stop Music');
    assert.equal(item.enabled, false);
    assert.equal(item.accelerator, undefined);
  }
  const line = (intro) =>
    describeMusicMenu(builtMenu(build({ intro }).template));
  assert.equal(
    line({ video: false, sound: true, music: true }),
    'intro music-menu stop-music=enabled shortcut=none below="Skip Opening"',
  );
  assert.equal(
    line({ video: false, sound: true }),
    'intro music-menu stop-music=disabled shortcut=none below="Skip Opening"',
  );
  assert.equal(describeMusicMenu(builtMenu(build().template)), null);
  assert.equal(describeMusicMenu(null), null);
});

test('describeIntroMenu reads the check marks of a built menu', () => {
  const line = (intro) =>
    describeIntroMenu(builtMenu(build({ intro }).template));
  assert.equal(
    line({ video: false, sound: true, skip: false }),
    'intro menu opening-video=off opening-sound=on skip-opening=disabled shortcut=none below="Settings…"',
  );
  // The key equivalent the built menu really holds.
  assert.equal(
    line({ video: true, sound: false, skip: true }),
    'intro menu opening-video=on opening-sound=off skip-opening=enabled shortcut=Escape below="Settings…"',
  );
  // No opening items (the opening is off) or no menu: no line.
  assert.equal(describeIntroMenu(builtMenu(build().template)), null);
  assert.equal(describeIntroMenu(null), null);
  assert.equal(describeIntroMenu({}), null);
});

// desktop.log masks the value of any name that looks like a secret (`key=`
// among them): the menu line must come through whole, or the end-to-end
// check reads *** (seen in the first run of this rule).
test('the opening menu line passes the log redactor unchanged', async () => {
  const { createRedactor } = await import('../src/core/logs.js');
  const { isSecretName } = await import('../src/server/secretNames.mjs');
  const redact = createRedactor(isSecretName);
  for (const skip of [true, false]) {
    const line = describeIntroMenu(
      builtMenu(build({ intro: { video: true, sound: true, skip } }).template),
    );
    assert.equal(redact(line), line);
  }
});

// SPEC 13.3 point 18: while the opening covers the window, the View items
// that would act on whichever contents has the keyboard (the overlay) are
// disabled: Reload, Force Reload, Toggle Developer Tools and the zoom items.
// The keys are swallowed by the shell already; this is the mouse's way in.
const COVERED_ROLES = [
  'reload',
  'forceReload',
  'toggleDevTools',
  'resetZoom',
  'zoomIn',
  'zoomOut',
];

test('while the opening covers the window the View items that act on it are disabled', () => {
  const covered = buildMenuTemplate({
    appName: 'Mixantir',
    mode: 'starting',
    intro: { video: true, sound: true, skip: true, covering: true },
  });
  const view = submenu(covered, 'View');
  for (const item of view) {
    if (COVERED_ROLES.includes(item.role))
      assert.equal(item.enabled, false, `${item.role} enabled`);
    else if (item.role) assert.notEqual(item.enabled, false, item.role);
  }
  // Both zoom-in items (the visible one and Cmd+=).
  assert.equal(
    view.filter((item) => item.role === 'zoomIn' && item.enabled === false)
      .length,
    2,
  );
  // Full screen and every other menu stay as they are.
  assert.equal(
    view.find((item) => item.role === 'togglefullscreen').enabled,
    undefined,
  );
  const open = buildMenuTemplate({
    appName: 'Mixantir',
    mode: 'starting',
    intro: { video: true, sound: true, skip: true },
  });
  for (const label of ['Mixantir', 'File', 'Edit', 'History', 'Window', 'Help'])
    assert.deepEqual(
      strip(submenu(covered, label)),
      strip(submenu(open, label)),
    );
  // Not covering (after the handoff, or the opening off): today's View.
  for (const intro of [
    { video: true, sound: true, skip: false, covering: false },
    { video: true, sound: true, skip: false },
    null,
  ])
    assert.deepEqual(
      strip(submenu(build({ intro }).template, 'View')),
      strip(submenu(build().template, 'View')),
    );
});

test('describeViewMenu says whether the View items that act on the overlay are enabled', async () => {
  const line = (intro) =>
    describeViewMenu(builtMenu(build({ intro }).template));
  assert.equal(
    line({ video: true, sound: true, skip: true, covering: true }),
    'intro view-menu reload=disabled devtools=disabled zoom=disabled',
  );
  assert.equal(
    line({ video: true, sound: true, skip: false, covering: false }),
    'intro view-menu reload=enabled devtools=enabled zoom=enabled',
  );
  assert.equal(
    line(null),
    'intro view-menu reload=enabled devtools=enabled zoom=enabled',
  );
  assert.equal(describeViewMenu(null), null);
  assert.equal(describeViewMenu({}), null);
  assert.equal(describeViewMenu({ items: [{ label: 'File' }] }), null);
  // Electron gives a built item its role in lower case.
  const lower = builtMenu(
    build({ intro: { video: true, sound: true, covering: true } }).template,
  );
  for (const top of lower.items)
    for (const item of top.submenu?.items ?? [])
      if (typeof item.role === 'string') item.role = item.role.toLowerCase();
  assert.equal(
    describeViewMenu(lower),
    'intro view-menu reload=disabled devtools=disabled zoom=disabled',
  );
  // It passes the log redactor whole, like the opening's menu line.
  const { createRedactor } = await import('../src/core/logs.js');
  const { isSecretName } = await import('../src/server/secretNames.mjs');
  const redact = createRedactor(isSecretName);
  const covered = line({ video: true, sound: true, covering: true });
  assert.equal(redact(covered), covered);
});
