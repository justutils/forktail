import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fallbackLanguage, resolveLanguage, translate } from '../src/i18n/core.ts';
import { catalogs, languages } from '../src/i18n/catalogs.ts';

const placeholders = text => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();

test('every language has a catalog with the same keys as the others', () => {
  const [first, ...others] = languages.map(language => language.code);
  const reference = Object.keys(catalogs[first]).sort();
  for (const code of others) assert.deepEqual(Object.keys(catalogs[code]).sort(), reference, code);
});

test('every language uses the same placeholders for the same key', () => {
  const [first, ...others] = languages.map(language => language.code);
  for (const key of Object.keys(catalogs[first])) {
    for (const code of others) {
      assert.deepEqual(placeholders(catalogs[code][key]), placeholders(catalogs[first][key]), `${code}: ${key}`);
    }
  }
});

test('no catalog entry is empty', () => {
  for (const [code, catalog] of Object.entries(catalogs)) {
    for (const [key, text] of Object.entries(catalog)) assert.ok(text.trim(), `${code}: ${key}`);
  }
});

test('the system language is matched on its first supported tag, else English', () => {
  assert.equal(resolveLanguage('system', ['it-IT', 'en-US']), 'it');
  assert.equal(resolveLanguage('system', ['de-DE', 'it']), 'it');
  assert.equal(resolveLanguage('system', ['EN-gb']), 'en');
  assert.equal(resolveLanguage('system', ['de-DE', 'fr']), 'en');
  assert.equal(resolveLanguage('system', []), fallbackLanguage);
  assert.equal(fallbackLanguage, 'en');
});

test('an explicit choice wins over the system language; unknown values mean system', () => {
  assert.equal(resolveLanguage('en', ['it-IT']), 'en');
  assert.equal(resolveLanguage('it', ['en-US']), 'it');
  assert.equal(resolveLanguage('xx', ['it-IT']), 'it');
  assert.equal(resolveLanguage(undefined, ['de']), 'en');
});

test('translate fills placeholders and leaves unknown ones visible', () => {
  const catalog = { hello: 'Ciao {name}', plain: 'Ok' };
  assert.equal(translate(catalog, 'it', 'hello', { name: 'Ada' }), 'Ciao Ada');
  assert.equal(translate(catalog, 'it', 'hello'), 'Ciao {name}');
  assert.equal(translate(catalog, 'it', 'plain'), 'Ok');
});

test('translate picks the plural form from the count', () => {
  const catalog = { 'commits.one': '{count} commit', 'commits.other': '{count} commits' };
  assert.equal(translate(catalog, 'en', 'commits', { count: 1 }), '1 commit');
  assert.equal(translate(catalog, 'en', 'commits', { count: 3 }), '3 commits');
  assert.equal(translate(catalog, 'en', 'commits', { count: 0 }), '0 commits');
});

test('a missing key falls back to the key itself', () => {
  assert.equal(translate({}, 'en', 'nope.key'), 'nope.key');
});
