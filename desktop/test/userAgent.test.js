import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { desktopUserAgent, productTokenName } from '../src/core/userAgent.js';

const DESK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('desktopUserAgent names the product with its own token', () => {
  // Electron's own agent for the product "Mixantir".
  const input =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Mixantir/0.1.0 Chrome/156.0.8078.100 Electron/45.4.1 Safari/537.36';
  const result = desktopUserAgent(input, '0.1.0', 'Mixantir');
  assert.equal(
    result,
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Mixantir/0.1.0 Chrome/156.0.8078.100 Electron/45.4.1 Safari/537.36',
  );
  assert.doesNotMatch(result, /Pinokio\//);
});

test('desktopUserAgent makes the product token plain ASCII', () => {
  // The old product name, as Electron wrote it: the same rule as before.
  const input =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) God'sEyeView/0.1.0 Chrome/156.0.8078.100 Electron/45.4.1 Safari/537.36";
  const result = desktopUserAgent(input, '0.1.0', "God's Eye View");
  assert.equal(
    result,
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) GodsEyeView/0.1.0 Chrome/156.0.8078.100 Electron/45.4.1 Safari/537.36',
  );
  assert.equal(result.includes("'"), false);
  assert.equal(productTokenName('Mixantir'), 'Mixantir');
  assert.equal(productTokenName('Ünï Côdé 2'), 'nCd2');
  assert.equal(productTokenName(undefined), '');
});

test('desktopUserAgent takes the token from the productName in package.json', () => {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(DESK, 'package.json'), 'utf8'),
  );
  const input = 'Mozilla/5.0 (X) Something/1 Chrome/1 Safari/1';
  assert.equal(
    desktopUserAgent(input, '0.1.0', pkg.productName),
    'Mozilla/5.0 (X) Mixantir/0.1.0 Chrome/1 Safari/1',
  );
});

test('desktopUserAgent keeps an agent without a product token', () => {
  const plain =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.100 Safari/537.36';
  assert.equal(desktopUserAgent(plain, '0.1.0', 'Mixantir'), plain);
  const noChrome =
    'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15';
  assert.equal(desktopUserAgent(noChrome, '0.1.0', 'Mixantir'), noChrome);
});

test('desktopUserAgent drops the token when the name gives none', () => {
  const input = "Mozilla/5.0 (X) Pinokio/3.0 Chrome/1 Na'me/2";
  assert.equal(
    desktopUserAgent(input, '0.1.0', "'' --"),
    "Mozilla/5.0 (X) Chrome/1 Na'me/2",
  );
  assert.equal(
    desktopUserAgent(input, '0.1.0', null),
    "Mozilla/5.0 (X) Chrome/1 Na'me/2",
  );
  assert.equal(desktopUserAgent(null, '0.1.0', 'Mixantir'), null);
});

test('desktopUserAgent replaces only the first token before Chrome', () => {
  const input = 'Mozilla/5.0 (X) A/1 Chrome/1 B/2 Chrome/2';
  assert.equal(
    desktopUserAgent(input, '9.9.9', 'Mixantir'),
    'Mozilla/5.0 (X) Mixantir/9.9.9 Chrome/1 B/2 Chrome/2',
  );
});

test('desktopUserAgent never lets a Pinokio token through', () => {
  const input =
    'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Pinokio/3.0 Chrome/156.0 Safari/537.36';
  assert.doesNotMatch(
    desktopUserAgent(input, '0.1.0', 'Mixantir'),
    /Pinokio\//,
  );
});
