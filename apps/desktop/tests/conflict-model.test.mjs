import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConflicts, buildText, conflictCount } from '../src/conflict-model.ts';
import { diffWords, sideBySide } from '../src/text-diff.ts';

const file = [
  'import os',
  '<<<<<<< HEAD',
  'timeout = 30',
  'retries = 3',
  '=======',
  'timeout = 60',
  '>>>>>>> feature/timeout',
  'print(timeout)',
  '<<<<<<< HEAD',
  'a = 1',
  '||||||| base',
  'a = 0',
  '=======',
  'a = 2',
  '>>>>>>> feature/timeout',
  '',
].join('\n');

test('conflicts are split from shared text with labels and line numbers', () => {
  const segments = parseConflicts(file);
  assert.equal(conflictCount(segments), 2);
  const [, first, , second] = segments;
  assert.equal(first.currentLabel, 'HEAD');
  assert.equal(first.incomingLabel, 'feature/timeout');
  assert.deepEqual(first.current, ['timeout = 30', 'retries = 3']);
  assert.deepEqual(first.incoming, ['timeout = 60']);
  assert.equal(first.currentStart, 2);
  assert.equal(second.currentStart, 5);
  assert.equal(second.incomingStart, 4);
  assert.deepEqual(second.base, ['a = 0']);
});

test('choices rebuild the file and unresolved conflicts keep their markers', () => {
  const segments = parseConflicts(file);
  assert.equal(buildText(segments, ['incoming', 'current-incoming']), 'import os\ntimeout = 60\nprint(timeout)\na = 1\na = 2\n');
  assert.equal(buildText(segments, [{ custom: 'timeout = 45' }, null]).split('\n').filter(line => line.startsWith('<<<<<<<')).length, 1);
  assert.equal(buildText(segments, [null, null]), file);
});

test('unterminated markers stay plain text', () => {
  assert.equal(conflictCount(parseConflicts('a\n<<<<<<< HEAD\nb\n')), 0);
});

test('side by side rows pair changed lines and highlight changed words', () => {
  const rows = sideBySide(['x = 1', 'keep', 'gone'], ['x = 2', 'keep'], 10, 20);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].left.line, 10);
  assert.equal(rows[0].right.line, 20);
  assert.deepEqual(rows[0].left.pieces.filter(piece => piece.changed).map(piece => piece.text), ['1']);
  assert.equal(rows[1].left.changed, false);
  assert.equal(rows[2].right, undefined);
  const words = diffWords('return run("ls") == 0', 'return run_shell("ls").ok');
  assert.ok(words.b.some(piece => piece.changed && piece.text.includes('run_shell')));
});
