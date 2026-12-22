import { test } from 'node:test';
import assert from 'node:assert/strict';
import { colorHunk, colorSides, highlightLines, isPlain, languageOf, mergePieces, parsePatch } from '../src/syntax-model.ts';
import { run, languages } from '../src/syntax-languages.ts';
import { parseConflicts } from '../src/conflict-model.ts';

const text = lines => lines.map(line => line.map(token => token.text).join(''));
const kindOf = (lines, word) => lines.flat().find(token => token.text.includes(word))?.kind;

test('the language comes from the extension or the file name', () => {
  assert.equal(languageOf('src/app.ts'), 'typescript');
  assert.equal(languageOf('src-tauri/src/LIB.RS'), 'rust');
  assert.equal(languageOf('deploy/Dockerfile'), 'dockerfile');
  assert.equal(languageOf('Dockerfile.dev'), 'dockerfile');
  assert.equal(languageOf('.bashrc'), 'bash');
  assert.equal(languageOf('settings.conf'), 'ini');
  for (const file of ['LICENSE', 'photo.xyz', 'dir.ts/readme', '.ts', 'a.constructor', 'constructor', '']) assert.equal(languageOf(file), null, file);
});

test('every language a file can map to is registered', () => {
  for (const file of ['a.ts', 'a.jsx', 'a.vue', 'a.toml', 'a.h', 'a.cs', 'a.kt', 'a.ps1', 'Makefile', 'a.sql', 'a.php', 'a.scss', 'a.less', 'a.lua', 'a.pl', 'a.diff', 'a.jsonc', 'a.yml', 'a.go', 'a.swift', 'a.java', 'a.rb', 'a.py', 'a.md']) {
    assert.ok(languages().includes(languageOf(file)), file);
  }
});

test('large texts stay plain', () => {
  assert.equal(isPlain('const a = 1;\n'.repeat(100)), false);
  assert.equal(isPlain('a\n'.repeat(8001)), true);
  assert.equal(isPlain('a'.repeat(2001)), true);
  assert.equal(isPlain('a'.repeat(2000) + '\n' + 'b'.repeat(2000)), false);
  assert.equal(isPlain(('a'.repeat(1000) + '\n').repeat(600)), true);
});

test('colours follow a comment over several lines and never change the text', () => {
  const source = '/* one\n two */\nconst a = "<b> & \'c\'";\r\n\n`x ${a + 1} y`';
  const lines = highlightLines(run, source, 'typescript');
  assert.deepEqual(text(lines), source.split('\n'));
  assert.match(kindOf(lines, 'one'), /hljs-comment/);
  assert.match(kindOf(lines, 'two'), /hljs-comment/);
  assert.match(kindOf(lines, 'const'), /hljs-keyword/);
  assert.match(kindOf(lines, '<b> &'), /hljs-string/);
  assert.deepEqual(highlightLines(run, '', 'typescript'), [[]]);
});

test('colours that would alter the text are dropped', () => {
  assert.equal(highlightLines(() => '<span class="x">other</span>', 'text', 'typescript'), null);
  assert.equal(highlightLines(() => { throw new Error('boom'); }, 'text', 'typescript'), null);
});

test('changed words keep their highlight across token borders', () => {
  const tokens = [{ text: 'const', kind: 'k' }, { text: ' foo = ', kind: '' }, { text: '"bar"', kind: 's' }];
  const pieces = [{ text: 'const fo', changed: false }, { text: 'o = "b', changed: true }, { text: 'ar"', changed: false }];
  assert.deepEqual(mergePieces(tokens, pieces), [
    { changed: false, tokens: [{ text: 'const', kind: 'k' }, { text: ' fo', kind: '' }] },
    { changed: true, tokens: [{ text: 'o = ', kind: '' }, { text: '"b', kind: 's' }] },
    { changed: false, tokens: [{ text: 'ar"', kind: 's' }] },
  ]);
});

const patch = [
  'diff --git a/q.sql b/q.sql', 'index 1..2 100644', '--- a/q.sql', '+++ b/q.sql',
  '@@ -1,3 +1,3 @@ select', ' select 1;', '--- old note', '+++ new', ' select 2;',
  '\\ No newline at end of file', '',
].join('\n');

test('a removed line that looks like a file header is still a removed line', () => {
  const lines = parsePatch(patch, 'fallback.ts');
  assert.deepEqual(lines.map(line => line.kind), ['meta', 'meta', 'meta', 'meta', 'hunk', 'context', 'removed', 'added', 'context', 'note', 'context']);
  assert.deepEqual(lines.map(line => line.text).join('\n'), patch);
  assert.deepEqual(lines.map(line => line.hunk), [undefined, undefined, undefined, undefined, undefined, 0, 0, 0, 0, undefined, undefined]);
  assert.equal(lines[5].file, 'q.sql');
});

test('each file of a patch keeps its own name; provider patches use the given one', () => {
  const two = '--- a/x.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-a\ndiff --git a/y.rs b/y.rs\n--- /dev/null\n+++ "b/y \\303\\250.rs"\n@@ -0,0 +1 @@\n+b';
  const rows = parsePatch(two, 'z.py').filter(line => line.hunk !== undefined);
  assert.deepEqual(rows.map(line => languageOf(line.file)), ['typescript', 'rust']);
  assert.deepEqual(rows.map(line => line.hunk), [0, 1]);
  assert.equal(parsePatch('@@ -1 +1 @@\n-a\n+b', 'z.py')[1].file, 'z.py');
});

test('a combined diff keeps the plain added and removed rows', () => {
  const lines = parsePatch('diff --cc a.ts\n@@@ -1,1 -1,1 +1,2 @@@\n++<<<<<<< HEAD\n +x\n--y', 'a.ts');
  assert.deepEqual(lines.map(line => line.kind), ['meta', 'hunk', 'added', 'context', 'removed']);
  assert.ok(lines.every(line => line.hunk === undefined));
});

test('a hunk is coloured with each side read on its own', () => {
  const lines = parsePatch('@@ -1,3 +1,3 @@\n const a = 1;\n-/* open\n+const b = 2;\n const c = 3;', 'a.ts').filter(line => line.hunk === 0);
  const colored = colorHunk(lines, value => highlightLines(run, value, 'typescript'));
  assert.deepEqual(text(colored), lines.map(line => line.text.slice(1)));
  assert.match(kindOf([colored[1]], 'open'), /hljs-comment/);
  assert.match(kindOf([colored[3]], 'const'), /hljs-keyword/);
  assert.equal(colorHunk(lines, () => null), null);
});

test('conflict sides are coloured with the code around them', () => {
  const segments = parseConflicts('/* start\n<<<<<<< a\nours */\n=======\ntheirs */\n>>>>>>> b\nconst x = 1;\n');
  const sides = colorSides(segments, value => highlightLines(run, value, 'typescript'));
  assert.deepEqual(text(sides.current[1]), ['ours */']);
  assert.deepEqual(text(sides.incoming[1]), ['theirs */']);
  assert.match(kindOf(sides.incoming[1], 'theirs'), /hljs-comment/);
  assert.match(kindOf(sides.current[2], 'const'), /hljs-keyword/);
  assert.equal(colorSides(segments, () => null), null);
});
