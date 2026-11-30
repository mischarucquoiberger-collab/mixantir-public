import test from 'node:test';
import assert from 'node:assert/strict';
import { CCTV_FEED_WORDS, cctvSourceMessageText } from './cctvFrames.js';
import { setLocale, t } from '../i18n/index.js';
import { LOCALES } from '../i18n/locale.js';

test("the server's snapshot messages are translated", (t_) => {
  t_.after(() => setLocale('en'));
  const expected = {
    'Serving last snapshot; refresh failed':
      'Letzter Snapshot wird gezeigt; Aktualisierung fehlgeschlagen',
    'Serving last snapshot; refresh pending':
      'Letzter Snapshot wird gezeigt; Aktualisierung läuft',
    'Cached snapshot active': 'Snapshot aus dem Cache aktiv',
    'Provider camera under adjustment': 'Kamera wird vom Anbieter justiert',
  };
  setLocale('de');
  for (const [english, german] of Object.entries(expected)) {
    assert.equal(cctvSourceMessageText(english), german);
  }
  setLocale('en');
  for (const english of Object.keys(expected)) {
    assert.equal(cctvSourceMessageText(english), english);
  }
  assert.equal(cctvSourceMessageText('Something new'), 'Something new');
});

test('every feed word is worded in every shipped language', (t_) => {
  t_.after(() => setLocale('en'));
  const values = { age: 'A', envVar: 'X' };
  setLocale('en');
  const english = Object.fromEntries(
    Object.entries(CCTV_FEED_WORDS).map(([name, word]) => [
      name,
      t(word, values),
    ]),
  );
  const locales = LOCALES.filter((locale) => locale !== 'en');
  assert.ok(locales.length >= 12);
  for (const locale of locales) {
    setLocale(locale);
    for (const [name, word] of Object.entries(CCTV_FEED_WORDS)) {
      assert.notEqual(
        t(word, values),
        english[name],
        `${locale} leaves ${name} in English`,
      );
    }
  }
});

test('the variable name survives', (t_) => {
  t_.after(() => setLocale('en'));
  for (const locale of ['ja', 'ar']) {
    setLocale(locale);
    assert.ok(
      t(CCTV_FEED_WORDS.keyAdd, {
        envVar: 'OTTAWA_CAMERA_CERTIFICATE',
      }).includes('OTTAWA_CAMERA_CERTIFICATE'),
      locale,
    );
  }
});

test('the word list is frozen and complete', () => {
  assert.ok(Object.isFrozen(CCTV_FEED_WORDS));
  assert.deepEqual(Object.keys(CCTV_FEED_WORDS), [
    'slow',
    'reconnecting',
    'offline',
    'lastFrame',
    'videoDown',
    'keyNotSet',
    'keyAdd',
    'keyCheck',
    'listUnavailable',
    'samplesShown',
    'liveVideo',
    'behind',
    'everySeconds',
    'everyMinutes',
  ]);
});
