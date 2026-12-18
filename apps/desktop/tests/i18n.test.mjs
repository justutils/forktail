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

import { readdirSync, readFileSync } from 'node:fs';
import { backendMessage, decodeMessage } from '../src/i18n/core.ts';

const coded = (code, params = {}, detail) =>
  '\u001fi18n:' + JSON.stringify({ code, params, ...(detail ? { detail } : {}) });

test('a coded backend message is translated, with its raw detail after it', () => {
  const catalog = { 'error.remote_missing': 'Il remote «{name}» non esiste.' };
  assert.equal(backendMessage(catalog, 'it', coded('remote_missing', { name: 'o' })), 'Il remote «o» non esiste.');
  assert.equal(backendMessage(catalog, 'it', coded('remote_missing', { name: 'o' }, 'fatal: x')), 'Il remote «o» non esiste.\n\nfatal: x');
});

test('a coded detail is translated too, so an inner provider error never shows as raw JSON', () => {
  const catalog = { 'error.outer': 'Fallito.', 'error.inner': 'Token scaduto.' };
  assert.equal(backendMessage(catalog, 'it', coded('outer', {}, coded('inner'))), 'Fallito.\n\nToken scaduto.');
});

test('plain backend text, such as git output, is shown untouched', () => {
  assert.equal(backendMessage({}, 'en', 'fatal: not a repository'), 'fatal: not a repository');
  assert.equal(decodeMessage('\u001fi18n:{broken'), null);
});

test('every code the Rust backend emits has an entry in every catalog', () => {
  const dir = new URL('../src-tauri/src/', import.meta.url);
  const codes = new Set();
  for (const file of readdirSync(dir).filter(name => name.endsWith('.rs') && name !== 'i18n.rs')) {
    const source = readFileSync(new URL(file, dir), 'utf8');
    for (const match of source.matchAll(/\bmessage\(\s*"([a-z0-9_]+)"/g)) codes.add(match[1]);
  }
  for (const [language, catalog] of Object.entries(catalogs)) {
    for (const code of codes) assert.ok(`error.${code}` in catalog || `error.${code}.other` in catalog, `${language}: error.${code}`);
  }
});

// Keys where `{count}` sits next to no noun that would have to agree with it.
const invariantCounts = new Set(['app.submodules.summary', 'sync.sheet.showFiles', 'sync.sheet.hideFiles', 'import.cloneCount', 'agent.badge.many']);

test('every text with a count is a pair of plural forms', () => {
  for (const [code, catalog] of Object.entries(catalogs)) {
    for (const [key, text] of Object.entries(catalog)) {
      const form = key.match(/^(.*)\.(one|other)$/);
      // A key may just end in the word "other" (an "Other…" menu entry): plurals are the ones with a count or a `.one`.
      if (form && (form[2] === 'one' || text.includes('{count}') || `${form[1]}.one` in catalog)) {
        assert.ok(`${form[1]}.one` in catalog && `${form[1]}.other` in catalog, `${code}: ${form[1]} needs .one and .other`);
      } else if (text.includes('{count}')) assert.ok(invariantCounts.has(key), `${code}: ${key} has a count but no plural forms`);
    }
  }
});

test('a count sent by the backend as text still picks the plural form', () => {
  const catalog = { 'error.done.one': '{count} commit', 'error.done.other': '{count} commits' };
  assert.equal(backendMessage(catalog, 'en', coded('done', { count: '1' })), '1 commit');
  assert.equal(backendMessage(catalog, 'en', coded('done', { count: '2' })), '2 commits');
});
