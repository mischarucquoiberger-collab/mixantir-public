import test from 'node:test';
import assert from 'node:assert/strict';
import {
  APP_SOUND_EVENT,
  CLICK_REQUEST_EVENT,
  CLICK_STORAGE_KEY,
  OWN_CLICK_SELECTOR,
  SOUND_SETTINGS_EVENT,
  renderClickSamples,
  startClickSound,
} from './clickSound.js';
import * as soundSettings from './soundSettings.js';

function fakeContext(log, { state = 'running', failStart = false } = {}) {
  return {
    sampleRate: 48000,
    state,
    currentTime: 0,
    destination: { name: 'destination' },
    resume() {
      log.push('resume');
      this.state = 'running';
      return Promise.resolve();
    },
    suspend() {
      log.push('suspend');
      this.state = 'suspended';
      return Promise.resolve();
    },
    close() {
      log.push('close');
      return Promise.resolve();
    },
    createBuffer(channels, length, rate) {
      const data = new Float32Array(length);
      return { channels, length, rate, getChannelData: () => data };
    },
    createGain() {
      return {
        gain: { value: 1 },
        connect() {},
        disconnect() {},
      };
    },
    createBufferSource() {
      return {
        playbackRate: { value: 1 },
        connect() {},
        disconnect() {},
        start(when) {
          if (failStart) throw new Error('no output device');
          log.push(`start:${when}:${this.playbackRate.value.toFixed(3)}`);
        },
      };
    },
  };
}

function fixture({
  stored = null,
  storageThrows = false,
  contextState,
  failStart = false,
  createContext,
} = {}) {
  const listeners = new Map();
  const log = [];
  let clock = 1000;
  const win = {
    addEventListener(name, fn, opts) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(fn);
      log.push(`listen:${name}:${opts?.capture === true}`);
    },
    removeEventListener(name, fn) {
      listeners.get(name)?.delete(fn);
    },
    dispatchEvent(event) {
      log.push(`event:${event.type}:${event.detail?.kind}`);
      for (const fn of listeners.get(event.type) ?? []) fn(event);
      return true;
    },
    CustomEvent: class {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
  };
  const doc = { visibilityState: 'visible', hidden: false };
  const storage = storageThrows
    ? {
        getItem() {
          throw new Error('denied');
        },
      }
    : { getItem: (key) => (key === CLICK_STORAGE_KEY ? stored : null) };
  let made = 0;
  const dispose = startClickSound({
    windowRef: win,
    documentRef: doc,
    storage,
    now: () => clock,
    random: () => 0.5,
    createContext:
      createContext ??
      (() => {
        made += 1;
        return fakeContext(log, { state: contextState, failStart });
      }),
  });
  const fire = (type, init = {}) => {
    const event = { type, isTrusted: true, ...init };
    for (const fn of listeners.get(type) ?? []) fn(event);
  };
  const press = ({ x = 10, y = 10, button = 0, id = 1 } = {}) =>
    fire('pointerdown', {
      button,
      pointerId: id,
      isPrimary: true,
      clientX: x,
      clientY: y,
    });
  const move = (x, y, id = 1) =>
    fire('pointermove', { pointerId: id, clientX: x, clientY: y });
  const release = ({ x = 10, y = 10, button = 0, id = 1 } = {}) =>
    fire('pointerup', { button, pointerId: id, clientX: x, clientY: y });
  const click = (init = {}) => {
    press(init);
    clock += 80;
    release(init);
    fire('click', { detail: 1, button: init.button ?? 0 });
  };
  return {
    win,
    doc,
    log,
    dispose,
    fire,
    press,
    move,
    release,
    click,
    advance: (ms) => {
      clock += ms;
    },
    count: () => win.__mixantirClicks?.count() ?? null,
    starts: () => log.filter((line) => line.startsWith('start:')).length,
    made: () => made,
    listeners,
  };
}

test('the buffer is about 50 ms, peaks near -14 dBFS, has no DC and silent ends', () => {
  for (const rate of [44100, 48000]) {
    const samples = renderClickSamples(rate);
    assert.ok(Math.abs(samples.length / rate - 0.05) < 0.001, `${rate}`);
    let peak = 0;
    let sum = 0;
    for (const value of samples) {
      peak = Math.max(peak, Math.abs(value));
      sum += value;
    }
    const dbfs = 20 * Math.log10(peak);
    assert.ok(dbfs >= -16 && dbfs <= -12, `peak ${dbfs.toFixed(2)} dBFS`);
    assert.ok(Math.abs(sum / samples.length) < 0.001, 'mean near zero');
    assert.ok(Math.abs(samples[0]) < 1e-4, 'first sample silent');
    assert.ok(Math.abs(samples.at(-1)) < 1e-4, 'last sample silent');
    // The first steps away from zero are small: no click at its own start.
    assert.ok(Math.abs(samples[1] - samples[0]) < 0.02);
  }
  assert.deepEqual(renderClickSamples(48000), renderClickSamples(48000));
});

test('listens on window in the capture phase and plays one source per click', () => {
  const f = fixture();
  assert.ok(f.log.includes('listen:pointerdown:true'));
  assert.ok(f.log.includes('listen:pointerup:true'));
  assert.ok(f.log.includes('listen:click:true'));
  assert.equal(f.made(), 0, 'no context before the first press');
  f.click();
  assert.equal(f.made(), 1, 'context made at the first press');
  assert.equal(f.starts(), 1);
  assert.equal(f.count(), 1);
  f.advance(100);
  f.click();
  assert.equal(f.made(), 1, 'one context for every click');
  assert.equal(f.count(), 2);
});

test('a drag, a long press and a secondary button are silent', () => {
  const f = fixture();
  f.press();
  f.move(14, 15);
  f.move(10, 10);
  f.release();
  assert.equal(f.count(), 0, 'moved more than 6 px on the way');
  f.advance(100);
  f.press();
  f.release({ x: 17, y: 10 });
  assert.equal(f.count(), 0, 'released 7 px away');
  f.advance(100);
  f.press();
  f.move(13, 14);
  f.release({ x: 13, y: 14 });
  assert.equal(f.count(), 1, 'a 5 px wobble is still a click');
  f.advance(100);
  f.press();
  f.advance(601);
  f.release();
  assert.equal(f.count(), 1, 'long press');
  f.advance(100);
  f.press();
  f.advance(600);
  f.release();
  assert.equal(f.count(), 2, '600 ms is still a click');
  f.advance(100);
  f.click({ button: 2 });
  f.fire('click', { detail: 0, button: 2 });
  assert.equal(f.count(), 2, 'secondary button');
  f.advance(100);
  f.press();
  f.fire('pointercancel', { pointerId: 1 });
  f.release();
  assert.equal(f.count(), 2, 'cancelled press');
});

test('keyboard activation sounds once; a mouse click is not counted twice', () => {
  const f = fixture();
  f.fire('click', { detail: 0, button: 0 });
  assert.equal(f.count(), 1, 'Enter or Space on a control');
  f.advance(100);
  f.click();
  assert.equal(
    f.count(),
    2,
    'pointer release sounds, its click event does not',
  );
  f.advance(100);
  f.fire('click', { detail: 0, button: 0, isTrusted: false });
  assert.equal(f.count(), 2, 'a click from code is silent');
});

test('silent while the page is hidden', () => {
  const f = fixture();
  f.doc.visibilityState = 'hidden';
  f.doc.hidden = true;
  f.click();
  f.fire('click', { detail: 0, button: 0 });
  assert.equal(f.count(), 0);
  f.doc.visibilityState = 'visible';
  f.doc.hidden = false;
  f.advance(100);
  f.click();
  assert.equal(f.count(), 1);
});

test('at most one sound per 25 ms', () => {
  const f = fixture();
  f.fire('click', { detail: 0, button: 0 });
  f.advance(10);
  f.fire('click', { detail: 0, button: 0 });
  f.advance(14);
  f.fire('click', { detail: 0, button: 0 });
  assert.equal(f.count(), 1);
  f.advance(1);
  f.fire('click', { detail: 0, button: 0 });
  assert.equal(f.count(), 2);
});

test('the switch: stored "0" is off, anything else or no storage is on', () => {
  const off = fixture({ stored: '0' });
  off.click();
  assert.equal(off.count(), 0);
  assert.equal(off.made(), 0, 'no audio context while off');
  for (const stored of ['1', null, 'yes']) {
    const on = fixture({ stored });
    on.click();
    assert.equal(on.count(), 1, String(stored));
  }
  const blocked = fixture({ storageThrows: true });
  blocked.click();
  assert.equal(blocked.count(), 1);
});

test('the settings event turns clicks off at once and back on', () => {
  const f = fixture();
  f.win.dispatchEvent(
    new f.win.CustomEvent(SOUND_SETTINGS_EVENT, {
      detail: { music: true, clicks: false },
    }),
  );
  f.click();
  assert.equal(f.count(), 0);
  f.win.dispatchEvent(
    new f.win.CustomEvent(SOUND_SETTINGS_EVENT, { detail: { music: false } }),
  );
  f.advance(100);
  f.click();
  assert.equal(f.count(), 0, 'an event without clicks changes nothing');
  f.win.dispatchEvent(
    new f.win.CustomEvent(SOUND_SETTINGS_EVENT, {
      detail: { music: false, clicks: true },
    }),
  );
  f.advance(100);
  f.click();
  assert.equal(f.count(), 1);
});

test('the app-sound event goes out immediately before every sound', () => {
  const f = fixture();
  const seen = [];
  f.win.addEventListener(APP_SOUND_EVENT, (event) =>
    seen.push(event.detail.kind),
  );
  f.click();
  f.advance(100);
  f.fire('click', { detail: 0, button: 0 });
  const order = f.log.filter(
    (line) => line.startsWith('start:') || line.startsWith('event:mixantir'),
  );
  assert.deepEqual(order, [
    'event:mixantir:app-sound:click',
    'start:0:1.000',
    'event:mixantir:app-sound:click',
    'start:0:1.000',
  ]);
  assert.deepEqual(seen, ['click', 'click']);
});

test('each play varies rate within 4 % and level within 1 dB', () => {
  const log = [];
  const gains = [];
  const rates = [];
  let r = 0;
  const values = [0, 0, 0.999, 0.999];
  const listeners = new Map();
  const win = {
    addEventListener: (n, fn) => listeners.set(n, fn),
    removeEventListener() {},
    dispatchEvent() {},
    CustomEvent: class {},
  };
  const ctx = fakeContext(log);
  const gain = ctx.createGain.bind(ctx);
  ctx.createGain = () => {
    const node = gain();
    gains.push(node);
    return node;
  };
  const source = ctx.createBufferSource.bind(ctx);
  ctx.createBufferSource = () => {
    const node = source();
    rates.push(node);
    return node;
  };
  let clock = 0;
  startClickSound({
    windowRef: win,
    documentRef: {},
    storage: null,
    now: () => clock,
    random: () => values[r++ % values.length],
    createContext: () => ctx,
  });
  listeners.get('click')({ isTrusted: true, detail: 0, button: 0 });
  clock = 100;
  listeners.get('click')({ isTrusted: true, detail: 0, button: 0 });
  assert.ok(Math.abs(rates[0].playbackRate.value - 0.96) < 1e-9);
  assert.ok(Math.abs(gains[0].gain.value - 10 ** (-1 / 20)) < 1e-9);
  assert.ok(rates[1].playbackRate.value <= 1.04);
  assert.ok(gains[1].gain.value <= 10 ** (1 / 20));
});

test('a suspended context is resumed inside the press', () => {
  const f = fixture({ contextState: 'suspended' });
  f.press();
  assert.ok(f.log.includes('resume'));
});

test('failure is silent: no context, a throwing context, a failing start', () => {
  const none = fixture({ createContext: () => null });
  none.click();
  assert.equal(none.count(), 0);
  const throwing = fixture({
    createContext: () => {
      throw new Error('blocked');
    },
  });
  assert.doesNotThrow(() => throwing.click());
  assert.equal(throwing.count(), 0);
  const failing = fixture({ failStart: true });
  assert.doesNotThrow(() => failing.click());
  assert.equal(failing.count(), 0);
  assert.equal(startClickSound({ windowRef: {} })(), undefined);
});

test('dispose removes every listener, the debug surface and the context', () => {
  const f = fixture();
  f.click();
  f.dispose();
  f.dispose();
  for (const set of f.listeners.values()) assert.equal(set.size, 0);
  assert.equal(f.win.__mixantirClicks, undefined);
  assert.ok(f.log.includes('close'));
});

test('the CLICK SOUNDS switch sounds in its new state: no click turning them off, one turning them on', () => {
  const f = fixture();
  // The switch carries data-click-sound="own": it flips at its click, then
  // asks for its own click (src/ui/views/panels/SoundControl.vue).
  const own = {
    closest: (selector) => (selector === OWN_CLICK_SELECTOR ? own : null),
  };
  let on = true;
  const flip = () => {
    on = !on;
    f.win.dispatchEvent(
      new f.win.CustomEvent(SOUND_SETTINGS_EVENT, {
        detail: { music: true, clicks: on, motion: true },
      }),
    );
    soundSettings.requestClick(f.win);
  };
  const at = { button: 0, pointerId: 1, clientX: 10, clientY: 10 };
  const mouse = () => {
    f.fire('pointerdown', { ...at, isPrimary: true, target: own });
    f.advance(80);
    f.fire('pointerup', { ...at, target: own });
    f.fire('click', { detail: 1, button: 0, target: own });
    flip();
    f.advance(100);
  };
  const key = () => {
    f.fire('click', { detail: 0, button: 0, target: own });
    flip();
    f.advance(100);
  };
  mouse();
  assert.equal(f.count(), 0, 'turning the clicks off: no click');
  mouse();
  assert.equal(f.count(), 1, 'turning them on: one click');
  key();
  assert.equal(f.count(), 1, 'Enter turning them off: no click');
  key();
  assert.equal(f.count(), 2, 'Enter turning them on: one click');
  f.click();
  assert.equal(f.count(), 3, 'any other control sounds at its release');
  f.win.dispatchEvent(
    new f.win.CustomEvent(SOUND_SETTINGS_EVENT, {
      detail: { music: true, clicks: false, motion: true },
    }),
  );
  f.advance(100);
  soundSettings.requestClick(f.win);
  assert.equal(f.count(), 3, 'a request while they are off is silent');
});

test('the click request and the settings event are the ones the sound control sends', () => {
  assert.equal(CLICK_REQUEST_EVENT, soundSettings.CLICK_REQUEST_EVENT);
  assert.equal(SOUND_SETTINGS_EVENT, soundSettings.SETTINGS_EVENT);
  assert.equal(CLICK_STORAGE_KEY, soundSettings.CLICKS_KEY);
  assert.equal(OWN_CLICK_SELECTOR, '[data-click-sound="own"]');
});

test('switched off, the click context is suspended; the next click once on resumes it', () => {
  const f = fixture();
  f.click();
  assert.equal(f.count(), 1);
  const tell = (clicks) =>
    f.win.dispatchEvent(
      new f.win.CustomEvent(SOUND_SETTINGS_EVENT, {
        detail: { music: true, clicks, motion: true },
      }),
    );
  tell(false);
  assert.ok(f.log.includes('suspend'), 'no running context while off');
  f.advance(100);
  f.click();
  assert.equal(f.count(), 1);
  assert.equal(f.log.filter((line) => line === 'resume').length, 0);
  tell(true);
  f.advance(100);
  f.click();
  assert.equal(f.count(), 2);
  assert.ok(f.log.includes('resume'), 'resumed inside the press');
});
