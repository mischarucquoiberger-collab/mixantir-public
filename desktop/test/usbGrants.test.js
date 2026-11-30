import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  chooserItems,
  createUsbGrantStore,
  deviceKey,
} from '../src/core/usbGrants.js';

const APP = 'http://localhost:4173';
const RTL = { vendorId: 0x0bda, productId: 0x2838, serialNumber: '00000001' };

function memoryStore(initial = null) {
  const box = { saved: initial, saves: 0 };
  const store = createUsbGrantStore({
    load: () => box.saved,
    save: (value) => {
      box.saved = value;
      box.saves += 1;
    },
  });
  return { store, box };
}

test('deviceKey', () => {
  assert.equal(deviceKey(RTL), '3034:10296:00000001');
  assert.equal(
    deviceKey({ vendorId: 0x0bda, productId: 0x2832 }),
    '3034:10290:',
  );
});

test('chooserItems', () => {
  assert.deepEqual(
    chooserItems([
      {
        deviceId: 'a',
        vendorId: 0x0bda,
        productId: 0x2838,
        productName: 'RTL2838UHIDIR',
        serialNumber: '00000001',
      },
    ]),
    [{ deviceId: 'a', label: 'RTL2838UHIDIR (0bda:2838) · 00000001' }],
  );
  const [unnamed] = chooserItems([
    { deviceId: 'b', vendorId: 0x0bda, productId: 0x2832 },
  ]);
  assert.equal(unnamed.deviceId, 'b');
  assert.ok(unnamed.label.startsWith('USB device ('), unnamed.label);
  assert.equal(unnamed.label, 'USB device (0bda:2832)');
  assert.deepEqual(chooserItems(undefined), []);
  assert.deepEqual(chooserItems([null, { vendorId: 1, productId: 2 }]), []);
});

test('the grant store remembers a choice across a reload', () => {
  const first = memoryStore();
  assert.equal(first.store.has(APP, RTL), false);
  first.store.add(APP, RTL);
  assert.equal(first.box.saves, 1);
  assert.equal(first.store.has(APP, RTL), true);

  const reloaded = memoryStore(first.box.saved).store;
  assert.equal(reloaded.has(APP, RTL), true);
  assert.equal(reloaded.has(APP, { ...RTL, serialNumber: '00000002' }), false);
  assert.equal(reloaded.has('http://localhost:4174', RTL), false);
  assert.equal(reloaded.has(`${APP}/`, RTL), true);
  assert.deepEqual(reloaded.all(), [
    {
      origin: APP,
      vendorId: 0x0bda,
      productId: 0x2838,
      serialNumber: '00000001',
    },
  ]);
});

test('save receives JSON text, so the shell can write it as a file', () => {
  const { store, box } = memoryStore();
  store.add(APP, RTL);
  assert.equal(typeof box.saved, 'string');
  assert.ok(box.saved.endsWith('\n'));
  JSON.parse(box.saved);
});

test('a grant without a serial number matches any device of that model', () => {
  const { store } = memoryStore();
  store.add(APP, { vendorId: 0x0bda, productId: 0x2838 });
  assert.equal(store.has(APP, RTL), true);
  assert.equal(
    store.has(APP, { vendorId: 0x0bda, productId: 0x2838, serialNumber: '' }),
    true,
  );
  assert.equal(
    store.has(APP, { vendorId: 0x0bda, productId: 0x2832, serialNumber: '1' }),
    false,
  );
});

test('adding the same device twice keeps one grant', () => {
  const { store } = memoryStore();
  store.add(APP, RTL);
  store.add(APP, { ...RTL, productName: 'x' });
  assert.equal(store.all().length, 1);
});

test('the grant store survives a broken or missing file and a failing save', () => {
  for (const loaded of [
    undefined,
    null,
    '',
    '{',
    '[]',
    '42',
    '{"grants":"x"}',
  ]) {
    const { store } = memoryStore(loaded);
    assert.deepEqual(store.all(), [], String(loaded));
  }
  const partly = JSON.stringify({
    version: 1,
    grants: [
      { origin: APP, vendorId: 3034, productId: 10296, serialNumber: '1' },
      { origin: APP, vendorId: 'x', productId: 10296 },
      { origin: 5, vendorId: 1, productId: 2 },
      { origin: APP, vendorId: 70000, productId: 2 },
    ],
  });
  assert.equal(memoryStore(partly).store.all().length, 1);

  const throwingLoad = createUsbGrantStore({
    load: () => {
      throw new Error('EACCES');
    },
    save: () => {},
  });
  assert.deepEqual(throwingLoad.all(), []);

  const errors = [];
  const failingSave = createUsbGrantStore({
    load: () => null,
    save: () => {
      throw new Error('disk full');
    },
    onError: (error) => errors.push(error.message),
  });
  failingSave.add(APP, RTL);
  assert.equal(failingSave.has(APP, RTL), true);
  assert.deepEqual(errors, ['disk full']);
});

test('the grant store refuses devices it cannot identify', () => {
  const { store, box } = memoryStore();
  store.add(APP, null);
  store.add(APP, { vendorId: 'x', productId: 1 });
  store.add('not a url', RTL);
  assert.equal(box.saves, 0);
  assert.deepEqual(store.all(), []);
  assert.equal(store.has(APP, null), false);
});
