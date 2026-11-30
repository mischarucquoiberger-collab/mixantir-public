// The opening's settings file and its switch (SPEC 6).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_INTRO_PREFS,
  INTRO_SETTINGS_FILE,
  introFinaleFor,
  introModeFor,
  initialIntroSettings,
  introSettingsAtStart,
  introSongFor,
  isIntroEnabled,
  parseIntroPrefs,
  serializeIntroPrefs,
} from '../src/core/introPrefs.js';

// No film by default (SPEC 17.2 point 5): Opening Video is off. The dark
// ending by default (SPEC 18): finaleLight is off.
const DEFAULTS = {
  openingVideo: false,
  openingSound: true,
  finaleLight: false,
  songEffects: true,
  songContinues: true,
};
const SONG_ON = { songEffects: true, songContinues: true };

test('the file name and the defaults', () => {
  assert.equal(INTRO_SETTINGS_FILE, 'intro-settings.json');
  assert.deepEqual({ ...DEFAULT_INTRO_PREFS }, DEFAULTS);
  assert.ok(Object.isFrozen(DEFAULT_INTRO_PREFS));
});

test('no file gives the defaults without an error', () => {
  assert.deepEqual(parseIntroPrefs(null), { prefs: DEFAULTS, error: null });
  assert.deepEqual(parseIntroPrefs(undefined), {
    prefs: DEFAULTS,
    error: null,
  });
});

test('a valid file is read as it is', () => {
  assert.deepEqual(
    parseIntroPrefs('{"version":1,"openingVideo":false,"openingSound":false}'),
    {
      prefs: {
        openingVideo: false,
        openingSound: false,
        finaleLight: false,
        ...SONG_ON,
      },
      error: null,
    },
  );
  assert.deepEqual(
    parseIntroPrefs('{"version":1,"openingVideo":true,"openingSound":false}')
      .prefs,
    { openingVideo: true, openingSound: false, finaleLight: false, ...SONG_ON },
  );
  // The white ending only when the file asks for it.
  assert.deepEqual(parseIntroPrefs('{"version":1,"finaleLight":true}').prefs, {
    openingVideo: false,
    openingSound: true,
    finaleLight: true,
    ...SONG_ON,
  });
});

test('a missing or wrong field gives its default', () => {
  assert.deepEqual(parseIntroPrefs('{"version":1}').prefs, DEFAULTS);
  assert.deepEqual(
    parseIntroPrefs('{"version":1,"openingVideo":"no","openingSound":0}').prefs,
    DEFAULTS,
  );
  assert.deepEqual(
    parseIntroPrefs('{"version":1,"openingVideo":false,"openingSound":null}')
      .prefs,
    { openingVideo: false, openingSound: true, finaleLight: false, ...SONG_ON },
  );
  // Unknown fields are not kept.
  assert.deepEqual(
    Object.keys(parseIntroPrefs('{"version":1,"x":1}').prefs).sort(),
    [
      'finaleLight',
      'openingSound',
      'openingVideo',
      'songContinues',
      'songEffects',
    ],
  );
});

test('junk, another shape or another version gives the defaults and says why', () => {
  for (const text of [
    '',
    'not json',
    '[]',
    '"text"',
    'null',
    '42',
    '{"version":2,"openingVideo":false}',
    '{"version":"1","openingVideo":false}',
  ]) {
    const { prefs, error } = parseIntroPrefs(text);
    assert.deepEqual(prefs, DEFAULTS, text);
    assert.equal(typeof error, 'string', text);
    assert.ok(error.startsWith('intro-settings.json '), text);
  }
});

// SPEC 13.3 point 17: somebody who writes only {"songEffects": false} gets
// what they wrote. A file without "version" is read as version 1; another
// version still gives the defaults (above).
test('a file without a version is read as version 1', () => {
  assert.deepEqual(parseIntroPrefs('{"songEffects":false}'), {
    prefs: { ...DEFAULTS, songEffects: false },
    error: null,
  });
  assert.deepEqual(parseIntroPrefs('{"openingVideo":false}'), {
    prefs: { ...DEFAULTS, openingVideo: false },
    error: null,
  });
  // Unknown keys are ignored, missing ones take their defaults.
  assert.deepEqual(parseIntroPrefs('{"finaleLight":true,"shiny":true}'), {
    prefs: { ...DEFAULTS, finaleLight: true },
    error: null,
  });
  assert.deepEqual(parseIntroPrefs('{}'), { prefs: DEFAULTS, error: null });
  // A version that is there but not 1 is still another version.
  for (const text of ['{"version":null}', '{"version":0,"songEffects":false}'])
    assert.deepEqual(parseIntroPrefs(text).prefs, DEFAULTS, text);
});

// SPEC 13.3 point 17: at the first start the app writes the file with every
// switch in it, so that the owner finds them; a file that is there (even a
// broken one) is never written over.
test('the first start writes the file with every switch; an existing file is left alone', () => {
  assert.equal(initialIntroSettings(null), serializeIntroPrefs());
  assert.equal(initialIntroSettings(undefined), serializeIntroPrefs());
  const text = initialIntroSettings(null);
  assert.deepEqual(Object.keys(JSON.parse(text)), [
    'version',
    'openingVideo',
    'openingSound',
    'finaleLight',
    'songEffects',
    'songContinues',
  ]);
  for (const existing of ['', 'not json', '{"songEffects":false}', '{}'])
    assert.equal(initialIntroSettings(existing), null, existing);
});

test('a long version value is cut short in the error (it goes into desktop.log)', () => {
  const long = 'x'.repeat(5000);
  const { error } = parseIntroPrefs(JSON.stringify({ version: long }));
  assert.ok(error.length < 120, `${error.length} characters`);
  assert.match(error, /^intro-settings\.json has version "x{39}…, not 1$/);
  assert.equal(
    parseIntroPrefs('{"version":2}').error,
    'intro-settings.json has version 2, not 1',
  );
});

test('the returned settings are a fresh object every time', () => {
  const a = parseIntroPrefs(null).prefs;
  a.openingVideo = true;
  assert.equal(parseIntroPrefs(null).prefs.openingVideo, false);
  assert.equal(DEFAULT_INTRO_PREFS.openingVideo, false);
});

test('serialize writes the version and every field, and round-trips', () => {
  assert.equal(
    serializeIntroPrefs({ openingVideo: false, openingSound: true }),
    '{\n  "version": 1,\n  "openingVideo": false,\n  "openingSound": true,\n  "finaleLight": false,\n  "songEffects": true,\n  "songContinues": true\n}\n',
  );
  // The file a first start writes says that the film is off and that the
  // ending is the dark one (SPEC 18).
  assert.equal(
    serializeIntroPrefs(),
    '{\n  "version": 1,\n  "openingVideo": false,\n  "openingSound": true,\n  "finaleLight": false,\n  "songEffects": true,\n  "songContinues": true\n}\n',
  );
  assert.equal(
    serializeIntroPrefs({ openingVideo: 'x', openingSound: 0, other: 1 }),
    serializeIntroPrefs(),
  );
  for (const openingVideo of [true, false]) {
    for (const openingSound of [true, false]) {
      for (const finaleLight of [true, false]) {
        const prefs = { openingVideo, openingSound, finaleLight, ...SONG_ON };
        assert.deepEqual(parseIntroPrefs(serializeIntroPrefs(prefs)), {
          prefs,
          error: null,
        });
      }
    }
  }
});

test('the switch: on, off in end-to-end runs unless asked for, off with 0', () => {
  const cases = [
    [{}, true],
    [{ GEV_DESKTOP_INTRO: '1' }, true],
    [{ GEV_DESKTOP_INTRO: '0' }, false],
    [{ GEV_DESKTOP_INTRO: 'yes' }, true],
    [{ GEV_DESKTOP_E2E: '1' }, false],
    [{ GEV_DESKTOP_E2E: '1', GEV_DESKTOP_INTRO: '1' }, true],
    [{ GEV_DESKTOP_E2E: '1', GEV_DESKTOP_INTRO: '0' }, false],
    [{ GEV_DESKTOP_E2E: '1', GEV_DESKTOP_INTRO: 'true' }, false],
    [{ GEV_DESKTOP_E2E: '0' }, true],
    [{ GEV_DESKTOP_E2E: '0', GEV_DESKTOP_INTRO: '0' }, false],
  ];
  for (const [env, expected] of cases)
    assert.equal(isIntroEnabled(env), expected, JSON.stringify(env));
  assert.equal(isIntroEnabled(), true);
  assert.equal(isIntroEnabled(null), true);
});

test('the finale tone follows finaleLight (SPEC 11 point 19)', () => {
  assert.equal(introFinaleFor({ finaleLight: true }), 'light');
  assert.equal(introFinaleFor({ finaleLight: false }), 'dark');
  // The dark ending by default (SPEC 18).
  assert.equal(introFinaleFor({}), 'dark');
  assert.equal(introFinaleFor(null), 'dark');
  assert.equal(introFinaleFor(DEFAULT_INTRO_PREFS), 'dark');
  assert.equal(introFinaleFor(parseIntroPrefs(null).prefs), 'dark');
});

test('the mode follows Opening Video: the film only when it is on (SPEC 17.2 point 5)', () => {
  assert.equal(introModeFor({ openingVideo: true }), 'video');
  assert.equal(introModeFor({ openingVideo: false }), 'loading');
  assert.equal(introModeFor({}), 'loading');
  assert.equal(introModeFor(null), 'loading');
  assert.equal(introModeFor(DEFAULT_INTRO_PREFS), 'loading');
  assert.equal(introModeFor(parseIntroPrefs(null).prefs), 'loading');
});

test('the song switches (SPEC 12.7): songEffects and songContinues, on by default, kept by every write', () => {
  assert.deepEqual(parseIntroPrefs('{"version":1,"songEffects":false}').prefs, {
    ...DEFAULTS,
    songEffects: false,
  });
  assert.deepEqual(
    parseIntroPrefs('{"version":1,"songContinues":false,"songEffects":"no"}')
      .prefs,
    { ...DEFAULTS, songContinues: false },
  );
  // A menu click rewrites the file: the hand-set switches stay.
  const hand = parseIntroPrefs(
    '{"version":1,"songEffects":false,"songContinues":false}',
  ).prefs;
  const after = parseIntroPrefs(
    serializeIntroPrefs({ ...hand, openingSound: false }),
  ).prefs;
  assert.equal(after.songEffects, false);
  assert.equal(after.songContinues, false);
  assert.equal(after.openingSound, false);
  for (const songEffects of [true, false])
    for (const songContinues of [true, false]) {
      const prefs = { ...DEFAULTS, songEffects, songContinues };
      assert.deepEqual(
        parseIntroPrefs(serializeIntroPrefs(prefs)).prefs,
        prefs,
      );
    }
  // What init carries.
  assert.deepEqual(introSongFor(DEFAULTS), SONG_ON);
  assert.deepEqual(introSongFor({ songEffects: false }), {
    songEffects: false,
    songContinues: true,
  });
  assert.deepEqual(introSongFor(null), SONG_ON);
});

// SPEC 15 point 10 (the breaker): a settings file that is there but cannot
// be read is never written over. Only a file that is really missing (the
// read says ENOENT and nothing at all is at its place) is written, for the
// first time; anything else runs with the defaults for this start, says why
// in one line, and leaves the file alone, also for the menu's clicks.
test('only a file that is really missing is written at the start; one that cannot be read never', () => {
  const missing = introSettingsAtStart({ code: 'ENOENT', entryCode: 'ENOENT' });
  assert.deepEqual(missing, {
    prefs: DEFAULTS,
    error: null,
    write: serializeIntroPrefs(),
    writable: true,
  });
  // There for a moment but unreadable, a folder in its place, a folder
  // path that is a file, and an error without a code.
  for (const code of [
    'EACCES',
    'EPERM',
    'EIO',
    'EMFILE',
    'ENFILE',
    'EISDIR',
    'ENOTDIR',
    'EBUSY',
  ]) {
    assert.deepEqual(
      introSettingsAtStart({ code, entryCode: null }),
      {
        prefs: DEFAULTS,
        error: `intro-settings.json cannot be read (${code}): the defaults hold for this start, and the file is not written`,
        write: null,
        writable: false,
      },
      code,
    );
  }
  assert.equal(introSettingsAtStart({ code: 'EACCES' }).write, null);
  assert.equal(introSettingsAtStart({ code: 'EACCES' }).writable, false);
  // A link to nothing: the read says ENOENT, but something is at the place
  // (writing would make the link's target).
  assert.deepEqual(introSettingsAtStart({ code: 'ENOENT', entryCode: null }), {
    prefs: DEFAULTS,
    error:
      'intro-settings.json is a link to a file that is not there: the defaults hold for this start, and the file is not written',
    write: null,
    writable: false,
  });
  // The read says ENOENT and the look at the place fails otherwise: not
  // known to be missing, so not written.
  assert.equal(
    introSettingsAtStart({ code: 'ENOENT', entryCode: 'EACCES' }).write,
    null,
  );
  // Odd input never throws and never writes.
  for (const odd of [null, undefined, {}, 'text', 7, { code: 7 }]) {
    const start = introSettingsAtStart(odd);
    assert.equal(start.write, null, String(odd));
    assert.equal(start.writable, false, String(odd));
    assert.deepEqual(start.prefs, DEFAULTS, String(odd));
    assert.match(
      start.error,
      /^intro-settings\.json cannot be read \(unknown\): /,
    );
  }
});

test('a file that was read is parsed as before, written by the menu, never at the start', () => {
  assert.deepEqual(introSettingsAtStart({ text: '{"songEffects":false}' }), {
    prefs: { ...DEFAULTS, songEffects: false },
    error: null,
    write: null,
    writable: true,
  });
  assert.deepEqual(introSettingsAtStart({ text: 'not json' }), {
    prefs: DEFAULTS,
    error: 'intro-settings.json is not JSON',
    write: null,
    writable: true,
  });
  // An empty file is a file.
  assert.equal(introSettingsAtStart({ text: '' }).write, null);
});
