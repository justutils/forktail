import assert from 'node:assert/strict';
import test from 'node:test';
import { planDrop } from '../src/drop-model.ts';

test('dropped folders are added, offered for selection or reported', () => {
  const repo = { path: '/work/app', relative_path: '' };
  const child = { path: '/work/many/one', relative_path: 'one' };
  const plan = planDrop([
    { folder: '/work/app', found: [repo] },
    { folder: '/work/many', found: [child] },
    { folder: '/work/many', found: [child] },
    { folder: '/work/empty/', found: [] },
    { folder: '/work/notes.txt', found: null },
  ]);
  assert.deepEqual(plan, { direct: ['/work/app'], nested: [child], empty: ['empty', 'notes.txt'] });
});
