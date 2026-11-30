import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSyntheticCctvSvg } from '../../server/providers/cctv/media.js';

const BASE = { cameraId: 'cam-1', label: 'Main St', city: 'Austin' };
const KINDS = ['offline', 'waiting', 'no-feed', 'maintenance', 'video-only'];
const SLASH = '#ffb454';

/** Every `<text>` element: its attributes, its font size and its character count. */
function texts(svg) {
  const out = [];
  for (const match of svg.matchAll(/<text\b([^>]*)>([^<]*)<\/text>/g)) {
    const attrs = match[1];
    const size = Number(/font-size="(\d+)"/.exec(attrs)?.[1]);
    const y = /\by="(\d+)"/.exec(attrs)?.[1];
    const content = match[2].replace(/&(?:#\d+|#x[0-9a-f]+|[a-z]+);/gi, '_');
    out.push({ y, size, count: Array.from(content).length, content: match[2] });
  }
  return out;
}

function headline(svg) {
  return texts(svg).find((t) => t.y === '332');
}

test('the offline card says so in large type', () => {
  const svg = buildSyntheticCctvSvg({
    ...BASE,
    status: 'UPSTREAM UNAVAILABLE',
  });
  assert.ok(svg.includes('CAMERA OFFLINE'));
  assert.ok(svg.includes('font-size="64"'));
  assert.ok(svg.includes('width="960" height="540" viewBox="0 0 960 540"'));
  assert.ok(svg.includes('<title>Camera offline: Main St</title>'));
  assert.ok(svg.includes(SLASH));
  assert.ok(svg.includes('No picture right now. Retrying automatically.'));
  assert.doesNotMatch(svg, /<script|href=|text-transform|<image/);
  assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
});

test("today's status words pick the right card", () => {
  const cases = [
    ['UPSTREAM UNAVAILABLE', 'CAMERA OFFLINE', true],
    ['NO UPSTREAM CONFIGURED', 'NO PICTURE AVAILABLE', true],
    ['WAITING FOR NEXT FRAME', 'WAITING FOR NEXT PICTURE', false],
    ['CAMERA UNDER ADJUSTMENT', 'CAMERA UNDER MAINTENANCE', false],
    [undefined, 'NO PICTURE AVAILABLE', true],
    ['', 'NO PICTURE AVAILABLE', true],
  ];
  for (const [status, expected, slash] of cases) {
    const svg = buildSyntheticCctvSvg({ ...BASE, status });
    assert.equal(headline(svg).content, expected, String(status));
    assert.equal(svg.includes(SLASH), slash, String(status));
  }
  const foo = buildSyntheticCctvSvg({ ...BASE, status: 'FOO' });
  assert.equal(headline(foo).content, 'FOO');
  assert.ok(foo.includes(SLASH));
  assert.equal(texts(foo).find((t) => t.y === '380').content, '');
  assert.ok(foo.includes('<title>Foo: Main St</title>'));

  const video = buildSyntheticCctvSvg({
    ...BASE,
    status: 'UPSTREAM UNAVAILABLE',
    kind: 'video-only',
  });
  assert.equal(headline(video).content, 'LIVE VIDEO CAMERA');
  assert.ok(
    video.includes('No still picture. Open the camera to play its stream.'),
  );
  for (const kind of ['waiting', 'maintenance', 'video-only']) {
    assert.ok(!buildSyntheticCctvSvg({ ...BASE, kind }).includes(SLASH), kind);
  }
  for (const kind of ['offline', 'no-feed']) {
    assert.ok(buildSyntheticCctvSvg({ ...BASE, kind }).includes(SLASH), kind);
  }
  for (const kind of ['waiting', 'maintenance']) {
    const svg = buildSyntheticCctvSvg({ ...BASE, kind });
    assert.equal(headline(svg).size, 52, kind);
  }
  for (const kind of ['offline', 'no-feed', 'video-only']) {
    assert.equal(
      headline(buildSyntheticCctvSvg({ ...BASE, kind })).size,
      64,
      kind,
    );
  }
  assert.equal(
    headline(
      buildSyntheticCctvSvg({ ...BASE, status: 'WAITING FOR NEXT FRAME' }),
    ).content,
    'WAITING FOR NEXT PICTURE',
  );
});

test('every text fits the card', () => {
  const long = 'W'.repeat(300);
  const inputs = [
    ...KINDS.map((kind) => ({ ...BASE, kind })),
    { ...BASE, status: 'X'.repeat(300) },
    ...KINDS.map((kind) => ({ cameraId: long, label: long, city: long, kind })),
    { cameraId: long, label: long, city: long, status: 'X'.repeat(300) },
    {
      cameraId: '&'.repeat(300),
      label: '<'.repeat(300),
      city: '"'.repeat(300),
      status: "'".repeat(300),
    },
  ];
  for (const input of inputs) {
    const svg = buildSyntheticCctvSvg(input);
    const all = texts(svg);
    assert.equal(all.length, 7);
    for (const t of all) {
      assert.ok(Number.isFinite(t.size), t.content);
      assert.ok(
        t.count * 0.62 * t.size <= 880,
        `${t.count} x ${t.size}: ${t.content}`,
      );
    }
    for (const y of ['58', '498']) {
      const row = all.filter((t) => t.y === y);
      assert.equal(row.length, 2);
      const width = row.reduce((sum, t) => sum + t.count * 0.62 * t.size, 0);
      assert.ok(width <= 856, `row ${y}: ${width}`);
    }
  }
});

test('text is escaped and long names are shortened', () => {
  const escaped = buildSyntheticCctvSvg({
    ...BASE,
    label: '<Camera & test>',
    status: 'UPSTREAM UNAVAILABLE',
  });
  assert.ok(escaped.includes('&lt;Camera &amp; test&gt;'));
  assert.ok(!escaped.includes('<Camera'));

  const label = 'L'.repeat(30) + 'M'.repeat(30);
  const svg = buildSyntheticCctvSvg({
    ...BASE,
    label,
    status: 'UPSTREAM UNAVAILABLE',
  });
  const labelText = texts(svg).find((t) => t.y === '440');
  assert.equal(labelText.content, `${label.slice(0, 55)}…`);
  assert.ok(svg.includes(`<title>Camera offline: ${label}</title>`));

  const status = buildSyntheticCctvSvg({ ...BASE, status: 'S'.repeat(40) });
  assert.equal(headline(status).content, `${'S'.repeat(26)}…`);
  assert.equal(headline(status).size, 52);
});

test('the same input gives the same card', () => {
  const now = new Date('2026-11-20T08:30:00Z');
  const a = buildSyntheticCctvSvg({
    ...BASE,
    status: 'UPSTREAM UNAVAILABLE',
    now,
  });
  const b = buildSyntheticCctvSvg({
    ...BASE,
    status: 'UPSTREAM UNAVAILABLE',
    now,
  });
  assert.equal(a, b);
  assert.ok(a.includes('2026-11-20 08:30:00Z'));
  assert.ok(a.includes('>MIXANTIR · CCTV</text>'));
  assert.ok(a.includes('>Austin</text>'));
  assert.ok(a.includes('>cam-1</text>'));
});

test('the card stays small', () => {
  const long = 'Q'.repeat(300);
  for (const kind of [...KINDS, undefined]) {
    const svg = buildSyntheticCctvSvg({
      cameraId: long,
      label: long,
      city: long,
      kind,
      status: long,
    });
    assert.ok(svg.length < 4096, `${kind}: ${svg.length}`);
  }
});

test('missing fields never print undefined', () => {
  const svg = buildSyntheticCctvSvg({});
  assert.ok(!svg.includes('undefined'));
  assert.ok(!svg.includes('null'));
  assert.equal(headline(svg).content, 'NO PICTURE AVAILABLE');
});

test('a status named like an object built-in is shown as the headline', () => {
  for (const status of [
    'toString',
    'constructor',
    '__proto__',
    'hasOwnProperty',
    'valueOf',
  ]) {
    const svg = buildSyntheticCctvSvg({ ...BASE, status });
    assert.equal(headline(svg).content, status, status);
    assert.ok(svg.includes(SLASH), status);
  }
});

test('characters XML cannot hold are left out of every text', () => {
  const bad = '\u0000\u0001\u0008\u000B\u000C\u000E\u001F￾￿';
  const svg = buildSyntheticCctvSvg({
    cameraId: `cam${bad}-1`,
    label: `bad${bad}name`,
    city: `Aus${bad}tin`,
    status: `ODD${bad} STATUS`,
  });
  assert.doesNotMatch(svg, /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/);
  assert.ok(svg.includes('>badname</text>'));
  assert.ok(svg.includes('<title>Odd status: badname</title>'));
  assert.ok(svg.includes('>Austin</text>'));
  assert.ok(svg.includes('>cam-1</text>'));
  assert.equal(headline(svg).content, 'ODD STATUS');
  // Tabs and line breaks are valid XML and stay as they are.
  const tab = buildSyntheticCctvSvg({ ...BASE, label: 'a\tb' });
  assert.ok(tab.includes('>a\tb</text>'));
});
