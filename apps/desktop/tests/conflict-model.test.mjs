import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConflicts, buildText, conflictCount, hasConflictMarkers, restoreEditorText } from '../src/conflict-model.ts';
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
  const text = 'a\n<<<<<<< HEAD\nb\n';
  assert.equal(conflictCount(parseConflicts(text)), 0);
  assert.equal(hasConflictMarkers(text), true);
  assert.equal(hasConflictMarkers('a\n>>>>>>> incoming\n'), true);
});

test('configured diff3 markers and mixed line endings round-trip exactly', () => {
  const text = 'before\r\n<<<<<<<<<<<< current  \r\nleft\n|||||||||||| ancestor\r\nbase\r\n============\r\nright\r\n>>>>>>>>>>>> incoming\r\nafter';
  const segments = parseConflicts(text, 12);
  assert.equal(conflictCount(segments), 1);
  assert.equal(conflictCount(parseConflicts(text)), 0);
  assert.equal(hasConflictMarkers(text, 12), true);
  assert.equal(hasConflictMarkers(text), false);
  assert.deepEqual(segments[1].base, ['base']);
  assert.equal(buildText(segments, [null]), text);
  assert.equal(buildText(segments, ['current']), 'before\r\nleft\nafter');
  assert.equal(buildText(segments, ['incoming-current']), 'before\r\nright\r\nleft\nafter');
  assert.equal(buildText(segments, [{ custom: 'new\nresult' }]), 'before\r\nnew\nresult\r\nafter');
  assert.equal(buildText(segments, [{ custom: 'left\nright' }]), 'before\r\nleft\nright\r\nafter');
});

test('resolve a final conflict without adding a missing newline', () => {
  const text = '<<<<<<< HEAD\nleft\n=======\nright\n>>>>>>> incoming\n';
  const segments = parseConflicts(text);
  const versions = { current: 'left', incoming: 'right\n' };
  assert.equal(buildText(segments, ['current'], versions), 'left');
  assert.equal(buildText(segments, ['incoming'], versions), 'right\n');
  assert.equal(buildText(segments, ['incoming-current'], versions), 'right\nleft');
  assert.equal(buildText(parseConflicts(text.trimEnd()), ['incoming']), 'right');
});

test('whole-file editing preserves original endings on unchanged and replaced lines', () => {
  const original = 'one\r\ntwo\nthree\rfour';
  assert.equal(restoreEditorText(original, 'one\ntwo\nthree\nfour'), original);
  assert.equal(restoreEditorText(original, 'one\nchanged\nthree\nfour'), 'one\r\nchanged\nthree\rfour');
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

test('large comparisons preserve known context and identify spans without a computed diff', () => {
  const lines = Array.from({ length: 3000 }, (_, index) => String(index));
  const edited = lines.slice();
  edited[1500] = 'changed';
  assert.equal(sideBySide(lines, lines).filter(row => row.left.changed).length, 0);
  assert.equal(sideBySide(lines, edited).filter(row => row.left.changed).length, 1);
  edited[1] = 'start';
  edited[2998] = 'end';
  const rows = sideBySide(lines, edited);
  assert.equal(rows[0].left.changed, false);
  assert.equal(rows[1].uncompared, true);
  assert.equal(rows.at(-1).uncompared, undefined);
});
