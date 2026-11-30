import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  decideDevicePermission,
  decidePermissionCheck,
  decidePermissionRequest,
} from '../src/core/permissions.js';
import { createUsbGrantStore } from '../src/core/usbGrants.js';

const appOrigin = 'http://localhost:4173';
const PAGE = 'http://localhost:4173/?welcome=0#lat=1&lon=2';
const YT = 'https://www.youtube.com/x';

function request(details) {
  return decidePermissionRequest(
    { requestingUrl: PAGE, ...details },
    { appOrigin },
  );
}

function check(details) {
  return decidePermissionCheck(
    { requestingOrigin: 'http://localhost:4173', ...details },
    { appOrigin },
  );
}

test('decidePermissionRequest', () => {
  assert.equal(request({ permission: 'media', mediaTypes: ['audio'] }), true);
  assert.equal(request({ permission: 'media', mediaTypes: ['video'] }), false);
  assert.equal(
    request({ permission: 'media', mediaTypes: ['audio', 'video'] }),
    false,
  );
  assert.equal(request({ permission: 'media', mediaTypes: [] }), false);
  assert.equal(request({ permission: 'media' }), false);
  assert.equal(request({ permission: 'geolocation' }), true);
  assert.equal(request({ permission: 'clipboard-sanitized-write' }), true);
  assert.equal(request({ permission: 'clipboard-read' }), false);
  assert.equal(request({ permission: 'notifications' }), false);
  assert.equal(
    request({
      permission: 'fullscreen',
      requestingUrl: 'https://www.youtube-nocookie.com/embed/x',
    }),
    true,
  );
  assert.equal(
    request({ permission: 'media', mediaTypes: ['audio'], requestingUrl: YT }),
    false,
  );
  assert.equal(
    request({
      permission: 'openExternal',
      externalURL: 'mailto:a@example.com',
    }),
    true,
  );
  assert.equal(
    request({ permission: 'openExternal', externalURL: 'zoommtg://x' }),
    false,
  );
  assert.equal(
    request({
      permission: 'openExternal',
      externalURL: 'https://example.com/',
    }),
    false,
  );
  assert.equal(request({ permission: 'openExternal' }), false);
  assert.equal(request({ permission: 'unknown' }), false);
});

test('decidePermissionRequest allows the rest of the app list only for the app', () => {
  for (const permission of [
    'speaker-selection',
    'background-sync',
    'usb',
    'fullscreen',
  ]) {
    assert.equal(request({ permission }), true, permission);
  }
  for (const permission of [
    'geolocation',
    'clipboard-sanitized-write',
    'speaker-selection',
    'background-sync',
    'usb',
  ]) {
    assert.equal(request({ permission, requestingUrl: YT }), false, permission);
  }
  for (const permission of [
    'automatic-fullscreen',
    'display-capture',
    'hid',
    'serial',
    'midi',
    'midiSysex',
    'mediaKeySystem',
    'storage-access',
    'top-level-storage-access',
    'pointerLock',
    'keyboardLock',
    'idle-detection',
    'window-management',
    'local-fonts',
  ]) {
    assert.equal(request({ permission }), false, permission);
  }
});

test('decidePermissionRequest treats an unparsable or foreign origin as other', () => {
  for (const requestingUrl of [
    undefined,
    '',
    'not a url',
    'file:///Users/x/index.html',
    'http://127.0.0.1:4173/',
    'http://localhost:4174/',
    'https://localhost:4173/',
  ]) {
    assert.equal(
      request({ permission: 'media', mediaTypes: ['audio'], requestingUrl }),
      false,
      String(requestingUrl),
    );
  }
  assert.equal(decidePermissionRequest(null, { appOrigin }), false);
  assert.equal(
    decidePermissionRequest(
      { permission: 'geolocation', requestingUrl: PAGE },
      {},
    ),
    false,
  );
});

test('decidePermissionCheck', () => {
  assert.equal(check({ permission: 'media', mediaType: 'audio' }), true);
  assert.equal(check({ permission: 'media', mediaType: 'video' }), false);
  assert.equal(check({ permission: 'media' }), true);
  assert.equal(check({ permission: 'usb' }), true);
  assert.equal(check({ permission: 'background-sync' }), true);
  assert.equal(check({ permission: 'speaker-selection' }), true);
  assert.equal(check({ permission: 'geolocation' }), true);
  assert.equal(check({ permission: 'clipboard-sanitized-write' }), true);
  assert.equal(check({ permission: 'automatic-fullscreen' }), false);
  assert.equal(check({ permission: 'notifications' }), false);
  assert.equal(check({ permission: 'clipboard-read' }), false);
  assert.equal(
    check({
      permission: 'background-sync',
      requestingOrigin: 'https://www.youtube-nocookie.com/',
    }),
    false,
  );
  assert.equal(
    check({
      permission: 'fullscreen',
      requestingOrigin: 'https://www.youtube-nocookie.com/',
    }),
    true,
  );
  assert.equal(
    check({
      permission: 'background-sync',
      requestingOrigin: 'http://localhost:4173/',
    }),
    true,
  );
  assert.equal(
    check({ permission: 'usb', requestingOrigin: 'not a url' }),
    false,
  );
  assert.equal(
    check({ permission: 'usb', requestingOrigin: undefined }),
    false,
  );
});

const RTL = { vendorId: 0x0bda, productId: 0x2838, serialNumber: '00000001' };

function storeWith(...grants) {
  let saved = null;
  const store = createUsbGrantStore({
    load: () => null,
    save: (v) => (saved = v),
  });
  for (const [origin, device] of grants) store.add(origin, device);
  return { store, saved: () => saved };
}

test('decideDevicePermission', () => {
  const { store: grants } = storeWith([appOrigin, RTL]);
  assert.equal(
    decideDevicePermission(
      { deviceType: 'usb', origin: appOrigin, device: RTL },
      { appOrigin, grants },
    ),
    true,
  );
  assert.equal(
    decideDevicePermission(
      { deviceType: 'usb', origin: 'http://localhost:4173/', device: RTL },
      { appOrigin, grants },
    ),
    true,
  );
  assert.equal(
    decideDevicePermission(
      { deviceType: 'hid', origin: appOrigin, device: RTL },
      { appOrigin, grants },
    ),
    false,
  );
  assert.equal(
    decideDevicePermission(
      { deviceType: 'usb', origin: 'https://www.youtube.com', device: RTL },
      { appOrigin, grants },
    ),
    false,
  );
  assert.equal(
    decideDevicePermission(
      {
        deviceType: 'usb',
        origin: appOrigin,
        device: { ...RTL, serialNumber: '2' },
      },
      { appOrigin, grants },
    ),
    false,
  );
  assert.equal(
    decideDevicePermission(
      { deviceType: 'usb', origin: appOrigin, device: RTL },
      { appOrigin },
    ),
    false,
  );
  assert.equal(decideDevicePermission(null, { appOrigin, grants }), false);
});
