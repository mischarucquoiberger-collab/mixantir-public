import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

import {
  LINK_PORT_RANGE,
  STRIP_SETUP_SCRIPT,
  appOriginFor,
  classifyNavigation,
  classifyWindowOpen,
  hasSetupParam,
  isExternalUrlAllowed,
  isLauncherPageUrl,
  reopenTarget,
  reopenUrlFor,
  resolveAppLink,
  withSetupParam,
} from '../src/core/navigation.js';

const APP = 'http://localhost:4173';

test('appOriginFor builds the localhost origin', () => {
  assert.equal(appOriginFor(4173), 'http://localhost:4173');
  assert.equal(appOriginFor(4341), 'http://localhost:4341');
});

test('LINK_PORT_RANGE is the range of D8, frozen', () => {
  assert.deepEqual([...LINK_PORT_RANGE], [4173, 4193]);
  assert.ok(Object.isFrozen(LINK_PORT_RANGE));
});

test('resolveAppLink', () => {
  const appOrigin = 'http://localhost:4174';
  const cases = [
    [
      'http://localhost:4173/share/AbC123',
      'http://localhost:4174/share/AbC123',
    ],
    [
      'http://127.0.0.1:4173/#lat=35.68&lon=139.76&alt=800',
      'http://localhost:4174/#lat=35.68&lon=139.76&alt=800',
    ],
    [
      '  http://localhost:4174/?welcome=1  ',
      'http://localhost:4174/?welcome=1',
    ],
    ['localhost:4173/?welcome=1', 'http://localhost:4174/?welcome=1'],
    ['?setup=1', 'http://localhost:4174/?setup=1'],
    ['#lat=1&lon=2', 'http://localhost:4174/#lat=1&lon=2'],
    ['/share/AbC123', 'http://localhost:4174/share/AbC123'],
  ];
  for (const [text, url] of cases) {
    assert.deepEqual(
      resolveAppLink(text, { appOrigin }),
      { ok: true, url },
      text,
    );
  }
});

test('resolveAppLink accepts the other loopback spellings and the app port', () => {
  const appOrigin = 'http://localhost:4341';
  assert.deepEqual(resolveAppLink('http://[::1]:4193/x?y=1#z', { appOrigin }), {
    ok: true,
    url: 'http://localhost:4341/x?y=1#z',
  });
  assert.deepEqual(resolveAppLink('127.0.0.1:4341/share/Q', { appOrigin }), {
    ok: true,
    url: 'http://localhost:4341/share/Q',
  });
  assert.deepEqual(
    resolveAppLink('http://localhost:4200/', {
      appOrigin,
      portRange: [4200, 4201],
    }),
    { ok: true, url: 'http://localhost:4341/' },
  );
});

test('resolveAppLink refuses everything else', () => {
  const appOrigin = 'http://localhost:4174';
  for (const text of ['', '   ', '\n\t']) {
    assert.deepEqual(
      resolveAppLink(text, { appOrigin }),
      { ok: false, reason: 'empty' },
      JSON.stringify(text),
    );
  }
  for (const text of [
    'https://example.com/',
    'https://localhost:4173/',
    'http://localhost:8080/',
    'http://localhost/',
    'http://example.com:4173/',
    'file:///etc/hosts',
    'javascript:alert(1)',
    'hello',
    '//example.com:4173/x',
    'localhost.example.com:4173/',
    'http://localhost:4194/',
    'http://localhost:4172/',
  ]) {
    assert.deepEqual(
      resolveAppLink(text, { appOrigin }),
      { ok: false, reason: 'not-gev' },
      text,
    );
  }
});

test('resolveAppLink never throws on odd input', () => {
  const appOrigin = 'http://localhost:4173';
  for (const text of [null, undefined, 42, {}, 'http://[', '%']) {
    const result = resolveAppLink(text, { appOrigin });
    assert.equal(result.ok, false);
  }
});

test('withSetupParam keeps the view', () => {
  assert.equal(
    withSetupParam('http://localhost:4173/?lang=fr#lat=1&lon=2'),
    'http://localhost:4173/?lang=fr&setup=1#lat=1&lon=2',
  );
  assert.equal(
    withSetupParam('http://localhost:4173/'),
    'http://localhost:4173/?setup=1',
  );
  assert.equal(
    withSetupParam('http://localhost:4173/share/AbC#lat=1'),
    'http://localhost:4173/share/AbC?setup=1#lat=1',
  );
  const already = 'http://localhost:4173/?setup=1&lang=fr#lat=1&lon=2';
  assert.equal(withSetupParam(already), already);
});

test('withSetupParam replaces another setup value and keeps the other parameters', () => {
  assert.equal(
    withSetupParam('http://localhost:4173/?setup=0&lang=fr'),
    'http://localhost:4173/?setup=1&lang=fr',
  );
  assert.equal(
    withSetupParam('http://localhost:4173/?q=a%20b&lang=fr'),
    'http://localhost:4173/?q=a%20b&lang=fr&setup=1',
  );
  assert.equal(withSetupParam('not a url'), null);
});

function runStrip(href) {
  const calls = [];
  const state = { marker: 1 };
  const history = {
    state,
    replaceState(...args) {
      calls.push(args);
    },
  };
  vm.runInNewContext(STRIP_SETUP_SCRIPT, { URL, location: { href }, history });
  return { calls, state };
}

test('STRIP_SETUP_SCRIPT is the exact statement of the spec', () => {
  assert.equal(
    STRIP_SETUP_SCRIPT,
    "(() => { const u = new URL(location.href); if (u.searchParams.get('setup') === '1') { u.searchParams.delete('setup'); history.replaceState(history.state, '', u.href); } })();",
  );
});

test('STRIP_SETUP_SCRIPT removes only the setup parameter', () => {
  const { calls, state } = runStrip(
    'http://localhost:4173/?lang=fr&setup=1#lat=1&lon=2',
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], state);
  assert.equal(calls[0][1], '');
  assert.equal(calls[0][2], 'http://localhost:4173/?lang=fr#lat=1&lon=2');

  assert.equal(
    runStrip('http://localhost:4173/?lang=fr#lat=1').calls.length,
    0,
  );
  assert.equal(runStrip('http://localhost:4173/?setup=0').calls.length, 0);
});

test('reopenUrlFor', () => {
  assert.equal(
    reopenUrlFor(
      'http://localhost:4173/?lang=fr#lat=1&lon=2',
      'http://localhost:4174',
    ),
    'http://localhost:4174/?lang=fr#lat=1&lon=2',
  );
  assert.equal(reopenUrlFor('about:blank', APP), 'http://localhost:4173/');
  assert.equal(reopenUrlFor(null, APP), 'http://localhost:4173/');
  assert.equal(reopenUrlFor(undefined, APP), 'http://localhost:4173/');
  assert.equal(reopenUrlFor('not a url', APP), 'http://localhost:4173/');
  assert.equal(
    reopenUrlFor('https://example.com/x?y#z', APP),
    'http://localhost:4173/',
  );
  assert.equal(
    reopenUrlFor('file:///Users/x/launcher.html', APP),
    'http://localhost:4173/',
  );
  assert.equal(
    reopenUrlFor('http://127.0.0.1:4341/share/AbC', APP),
    'http://localhost:4173/share/AbC',
  );
});

test('classifyNavigation', () => {
  const cases = [
    ['http://localhost:4173/?setup=1', 'app'],
    ['http://localhost:4173/dev/conformance/index.html', 'app'],
    ['https://example.com/', 'external'],
    ['http://localhost:4174/', 'external'],
    ['http://127.0.0.1:4173/', 'external'],
    ['mailto:a@example.com', 'external'],
    ['file:///etc/hosts', 'deny'],
    ['javascript:alert(1)', 'deny'],
    ['about:blank', 'deny'],
    ['not a url', 'deny'],
    ['zoommtg://x', 'deny'],
    ['data:text/html,hi', 'deny'],
    [undefined, 'deny'],
  ];
  for (const [url, expected] of cases) {
    assert.equal(classifyNavigation(url, APP), expected, String(url));
  }
});

test('classifyWindowOpen', () => {
  const cases = [
    ['http://localhost:4173/logo.svg', 'app-window'],
    ['https://www.youtube.com/watch?v=x', 'external'],
    ['mailto:a@example.com', 'external'],
    ['about:blank', 'deny'],
    ['file:///x', 'deny'],
    ['', 'deny'],
  ];
  for (const [url, expected] of cases) {
    assert.equal(classifyWindowOpen(url, APP), expected, url);
  }
});

test('isExternalUrlAllowed', () => {
  assert.equal(isExternalUrlAllowed('https://a.example/'), true);
  assert.equal(isExternalUrlAllowed('http://a.example/'), true);
  assert.equal(isExternalUrlAllowed('mailto:a@example.com'), true);
  assert.equal(isExternalUrlAllowed('x-apple.systempreferences:x'), false);
  assert.equal(isExternalUrlAllowed('file:///x'), false);
  assert.equal(isExternalUrlAllowed('javascript:alert(1)'), false);
  assert.equal(isExternalUrlAllowed('not a url'), false);
  assert.equal(isExternalUrlAllowed(null), false);
});

test('reopenTarget keeps setup=1 on a reopen and asks for the strip', () => {
  assert.deepEqual(
    reopenTarget(
      'http://localhost:4173/?setup=1#x',
      'http://localhost:4174',
      'http://localhost:4174/',
    ),
    { url: 'http://localhost:4174/?setup=1#x', stripSetup: true },
  );
  assert.deepEqual(
    reopenTarget(
      'http://localhost:4173/?lang=fr&setup=1',
      APP,
      'http://localhost:4173/',
    ),
    { url: 'http://localhost:4173/?lang=fr&setup=1', stripSetup: true },
  );
});

test('reopenTarget without setup=1 asks for no strip', () => {
  assert.deepEqual(
    reopenTarget('http://localhost:4173/?lang=fr#a', APP, `${APP}/`),
    { url: 'http://localhost:4173/?lang=fr#a', stripSetup: false },
  );
  assert.deepEqual(
    reopenTarget('http://localhost:4173/?setup=0', APP, `${APP}/`),
    { url: 'http://localhost:4173/?setup=0', stripSetup: false },
  );
  assert.deepEqual(
    reopenTarget('http://localhost:4173/#setup=1', APP, `${APP}/`),
    { url: 'http://localhost:4173/#setup=1', stripSetup: false },
  );
});

test('reopenTarget with no previous address opens the fresh address', () => {
  for (const previous of [null, undefined, '']) {
    assert.deepEqual(reopenTarget(previous, APP, `${APP}/`), {
      url: 'http://localhost:4173/',
      stripSetup: false,
    });
  }
  assert.deepEqual(
    reopenTarget('https://example.com/?setup=1', APP, `${APP}/`),
    { url: 'http://localhost:4173/', stripSetup: false },
  );
});

test('hasSetupParam reads only the query', () => {
  assert.equal(hasSetupParam('http://localhost:4173/?setup=1'), true);
  assert.equal(hasSetupParam('http://localhost:4173/?a=b&setup=1#c'), true);
  assert.equal(hasSetupParam('http://localhost:4173/?setup=2'), false);
  assert.equal(hasSetupParam('http://localhost:4173/#setup=1'), false);
  assert.equal(hasSetupParam('http://localhost:4173/'), false);
  assert.equal(hasSetupParam('not a url'), false);
  assert.equal(hasSetupParam(null), false);
});

// T16: the server log window gets its state only while it holds its page.
test('isLauncherPageUrl accepts only the shipped launcher page', () => {
  const page =
    '/Applications/God%27s%20Eye%20View.app/Contents/Resources/app.asar/src/ui/launcher.html';
  assert.equal(isLauncherPageUrl(`file://${page}`), true);
  assert.equal(isLauncherPageUrl(`file://${page}#x`), true);
  assert.equal(isLauncherPageUrl('file:///x/src/ui/prompt.html'), false);
  assert.equal(isLauncherPageUrl(`${APP}/src/ui/launcher.html`), false);
  assert.equal(isLauncherPageUrl(`${APP}/`), false);
  assert.equal(isLauncherPageUrl('file:///x/src/ui/launcher.html.evil'), false);
  assert.equal(isLauncherPageUrl('about:blank'), false);
  assert.equal(isLauncherPageUrl(''), false);
  assert.equal(isLauncherPageUrl(null), false);
});

test('Open in Browser opens the short loading page (SPEC 11 point 17)', async () => {
  const { browserUrlFor } = await import('../src/core/navigation.js');
  assert.equal(
    browserUrlFor('http://localhost:4173'),
    'http://localhost:4173/?intro=loading',
  );
  assert.equal(
    browserUrlFor('http://localhost:4174/some/path?x=1#y'),
    'http://localhost:4174/?intro=loading',
  );
});

// SPEC 13.3 point 19 (section 11 point 17 for every place the shell opens
// the app's own address in the default browser): the context menu's Open
// Link in Browser on a link of the app itself gets `intro=loading`; every
// other link goes out unchanged.
test('Open Link in Browser: an own-origin link gets intro=loading, others stay as they are', async () => {
  const { browserLinkFor } = await import('../src/core/navigation.js');
  const cases = [
    [`${APP}/`, `${APP}/?intro=loading`],
    [`${APP}`, `${APP}/?intro=loading`],
    // Path, the other parameters (byte for byte) and the hash are kept.
    [
      `${APP}/view?story=a%20b&q=x+y#v=1`,
      `${APP}/view?story=a%20b&q=x+y&intro=loading#v=1`,
    ],
    // An address that already says what it wants is left alone.
    [`${APP}/?intro=full`, `${APP}/?intro=full`],
    [`${APP}/?intro=0#v=2`, `${APP}/?intro=0#v=2`],
    // Another port, another host, another protocol: not the app.
    ['http://localhost:4174/', 'http://localhost:4174/'],
    ['http://127.0.0.1:4173/', 'http://127.0.0.1:4173/'],
    ['https://example.org/a?b=1', 'https://example.org/a?b=1'],
    ['mailto:someone@example.org', 'mailto:someone@example.org'],
  ];
  for (const [link, expected] of cases)
    assert.equal(browserLinkFor(link, APP), expected, link);
  // Without a running app (no origin) nothing is rewritten.
  assert.equal(browserLinkFor(`${APP}/`, null), `${APP}/`);
  assert.equal(browserLinkFor('not a url', APP), 'not a url');
});
