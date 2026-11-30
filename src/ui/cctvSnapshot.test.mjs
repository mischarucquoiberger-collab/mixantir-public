// src/ui/cctvSnapshot.test.mjs — T4: the helper behind the camera panel's
// picture tools (bigger view, save as PNG). It copies the picture already on
// screen into a canvas; it never asks the network for anything.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CCTV_FRAME_TOOLS_ENABLED,
  cctvFrameCamera,
  cctvFrameReady,
  cctvFrameToolsShown,
  cctvSnapshotFileName,
  copyCctvFrame,
  saveCctvFrame,
} from './cctvSnapshot.js';
import { presentCctvFeed } from './cctvFrames.js';

const SRC = '/api/cctv/frame/a?label=Main+St&city=Austin&lat=1&ts=7';
const FRAME = Object.freeze({
  cameraId: 'a',
  src: SRC,
  currentSrc: SRC,
  loading: false,
  error: false,
  hasFrame: true,
  loadedAt: 1000,
});
const LIVE_FEED = Object.freeze({ cameraId: 'a', state: 'live', tone: 'live' });
const shownInput = Object.freeze({
  enabled: true,
  frame: FRAME,
  live: false,
  broken: false,
  feed: LIVE_FEED,
});

test('the tools are on by default', () => {
  assert.equal(CCTV_FRAME_TOOLS_ENABLED, true);
});

test('the tools show for a still that is on screen', () => {
  assert.equal(cctvFrameToolsShown(shownInput), true);
  // A held picture under a stale, slow or unknown state is still on screen.
  for (const state of ['stale', 'slow', 'unknown', 'connecting'])
    assert.equal(
      cctvFrameToolsShown({ ...shownInput, feed: { state } }),
      true,
      state,
    );
  // A harness that never synced the feed words still shows its picture.
  assert.equal(cctvFrameToolsShown({ ...shownInput, feed: null }), true);
});

test('the tools stay away from anything that is not a shown still', () => {
  const cases = {
    'no picture': { frame: { ...FRAME, hasFrame: false } },
    'no source': { frame: { ...FRAME, src: '' } },
    'no frame at all': { frame: null },
    broken: { broken: true },
    offline: { feed: { cameraId: 'a', state: 'offline', tone: 'bad' } },
    'live video': { live: true },
    'layer off': { enabled: false },
    Québec: {
      feed: presentCctvFeed(
        { id: 'q', sourceKind: 'quebec-mtq', frameState: 'live' },
        true,
        FRAME,
      ),
    },
  };
  for (const [name, change] of Object.entries(cases))
    assert.equal(
      cctvFrameToolsShown({ ...shownInput, ...change }),
      false,
      name,
    );
  assert.equal(cctvFrameToolsShown(undefined), false);
});

test('the kill switch takes the tools away', () => {
  assert.equal(cctvFrameToolsShown(shownInput, false), false);
});

test('the camera is named from the URL of its picture', () => {
  assert.deepEqual(cctvFrameCamera(FRAME), { name: 'Main St', city: 'Austin' });
  // A first picture that failed still names its camera.
  assert.deepEqual(cctvFrameCamera({ ...FRAME, src: '', currentSrc: SRC }), {
    name: 'Main St',
    city: 'Austin',
  });
  assert.deepEqual(cctvFrameCamera(null), { name: '', city: '' });
  assert.deepEqual(cctvFrameCamera({ src: '::not a url::' }), {
    name: '',
    city: '',
  });
});

test('the file name reads city, camera and the local time of the picture', () => {
  const at = new Date(2026, 10, 23, 7, 41, 12).getTime();
  assert.equal(
    cctvSnapshotFileName({ city: 'Austin', name: 'Main St', at }),
    'Austin - Main St - 2026-11-23 07.41.12.png',
  );
  // Path and reserved characters are removed, spaces collapsed.
  assert.equal(
    cctvSnapshotFileName({
      city: 'Toronto/ON',
      name: ' Hwy 401 \\ Yonge: "E" <*?|> \u0007 ',
      at,
    }),
    'TorontoON - Hwy 401 Yonge E - 2026-11-23 07.41.12.png',
  );
  // No leading dot: never a hidden file.
  assert.equal(
    cctvSnapshotFileName({ city: '..', name: '.hidden', at }),
    'hidden - 2026-11-23 07.41.12.png',
  );
  // An empty city leaves no empty part.
  assert.equal(
    cctvSnapshotFileName({ city: '', name: 'Main St', at }),
    'Main St - 2026-11-23 07.41.12.png',
  );
  assert.equal(
    cctvSnapshotFileName({ city: '  ', name: '', at }),
    'CCTV - 2026-11-23 07.41.12.png',
  );
  // A very long name is cut.
  const long = cctvSnapshotFileName({ city: 'x'.repeat(300), name: 'y', at });
  assert.ok(long.length < 140, long);
  // Control and format characters (C1, bidi, zero width, BOM) are removed,
  // and a cut never leaves half of a surrogate pair.
  assert.equal(
    cctvSnapshotFileName({
      city: 'Cal\u0085gary\u202E',
      name: `a\u200B\uFEFF${'\u{1F600}'.repeat(40)}`,
      at,
    }),
    `Calgary - a${'\u{1F600}'.repeat(29)} - 2026-11-23 07.41.12.png`,
  );
  // Single digits are padded.
  assert.equal(
    cctvSnapshotFileName({
      city: 'A',
      name: 'B',
      at: new Date(2026, 0, 2, 3, 4, 5).getTime(),
    }),
    'A - B - 2026-01-02 03.04.05.png',
  );
});

test('a file name without a time takes the current one', () => {
  const before = Date.now();
  const name = cctvSnapshotFileName({ city: 'A', name: 'B', at: 0 });
  const stamp =
    /^A - B - (\d{4})-(\d\d)-(\d\d) (\d\d)\.(\d\d)\.(\d\d)\.png$/.exec(name);
  assert.ok(stamp, name);
  const [, y, mo, d, h, mi, s] = stamp.map(Number);
  const when = new Date(y, mo - 1, d, h, mi, s).getTime();
  assert.ok(when >= Math.floor(before / 1000) * 1000 - 1000);
  assert.ok(when <= Date.now());
});

/** A decoded picture, as the panel's `<img>` is once it has loaded. */
function picture(width = 640, height = 360) {
  return { complete: true, naturalWidth: width, naturalHeight: height };
}

/** A canvas whose 2D context records what is drawn. */
function fakeCanvas({ context = true } = {}) {
  const drawn = [];
  const canvas = {
    width: 0,
    height: 0,
    drawn,
    contexts: 0,
    getContext(kind) {
      this.contexts += 1;
      assert.equal(kind, '2d');
      return context
        ? { drawImage: (...args) => drawn.push(args), clearRect() {} }
        : null;
    },
  };
  return canvas;
}

test('a picture is ready once decoded with a size', () => {
  assert.equal(cctvFrameReady(picture()), true);
  assert.equal(cctvFrameReady({ ...picture(), complete: false }), false);
  assert.equal(cctvFrameReady({ ...picture(), naturalWidth: 0 }), false);
  assert.equal(cctvFrameReady(null), false);
});

test('the copy is the picture at its own size', () => {
  const image = picture(1280, 720);
  const canvas = fakeCanvas();
  assert.equal(copyCctvFrame(image, canvas), canvas);
  assert.equal(canvas.width, 1280);
  assert.equal(canvas.height, 720);
  assert.equal(canvas.drawn.length, 1);
  assert.equal(canvas.drawn[0][0], image);
  assert.deepEqual(canvas.drawn[0].slice(1), [0, 0, 1280, 720]);
});

test('nothing is copied from a picture that is not decoded', () => {
  const canvas = fakeCanvas();
  assert.equal(copyCctvFrame({ ...picture(), complete: false }, canvas), null);
  assert.equal(canvas.contexts, 0, 'no context for a picture not drawn');
  assert.equal(copyCctvFrame(picture(), null), null);
  // A canvas without a 2D context copies nothing and does not throw.
  assert.equal(copyCctvFrame(picture(), fakeCanvas({ context: false })), null);
});

test('a canvas that cannot draw the picture copies nothing', () => {
  const canvas = fakeCanvas();
  canvas.getContext = () => ({
    drawImage() {
      throw new Error('tainted');
    },
  });
  assert.equal(copyCctvFrame(picture(), canvas), null);
});

/** A document whose anchors record their clicks. */
function fakeDocument() {
  const clicks = [];
  const appended = [];
  return {
    clicks,
    appended,
    createElement(tag) {
      assert.equal(tag, 'a');
      const anchor = {
        hidden: false,
        href: '',
        download: '',
        removed: false,
        click() {
          clicks.push({ href: this.href, download: this.download });
        },
        remove() {
          this.removed = true;
        },
      };
      return anchor;
    },
    body: {
      appendChild(node) {
        appended.push(node);
        return node;
      },
    },
  };
}

test('saving hands the browser one PNG under the given name', async () => {
  const canvas = {
    toBlob(callback, type) {
      this.type = type;
      callback({ size: 3, type });
    },
  };
  const urls = { made: [], revoked: [] };
  const documentRef = fakeDocument();
  const saved = await saveCctvFrame(canvas, 'Austin - Main St.png', {
    documentRef,
    createObjectUrl: (blob) => {
      urls.made.push(blob);
      return 'blob:local/1';
    },
    revokeObjectUrl: (url) => urls.revoked.push(url),
  });
  assert.equal(saved, true);
  assert.equal(canvas.type, 'image/png');
  assert.deepEqual(documentRef.clicks, [
    { href: 'blob:local/1', download: 'Austin - Main St.png' },
  ]);
  assert.equal(documentRef.appended[0].hidden, true);
  assert.equal(documentRef.appended[0].removed, true);
  assert.deepEqual(urls.revoked, ['blob:local/1']);
});

test('a canvas that gives no PNG saves nothing', async () => {
  const documentRef = fakeDocument();
  const options = {
    documentRef,
    createObjectUrl: () => assert.fail('no URL without a blob'),
    revokeObjectUrl() {},
  };
  assert.equal(
    await saveCctvFrame(
      { toBlob: (callback) => callback(null) },
      'x.png',
      options,
    ),
    false,
  );
  assert.equal(
    await saveCctvFrame(
      {
        toBlob() {
          throw new Error('tainted');
        },
      },
      'x.png',
      options,
    ),
    false,
  );
  assert.equal(await saveCctvFrame(null, 'x.png', options), false);
  assert.deepEqual(documentRef.clicks, []);
});
