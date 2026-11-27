import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectAll, selectedPaths } from '../src/import-selection.ts';

const candidates = [
  { path: '/demo/existing', imported: true },
  { path: '/demo/new', imported: false },
];

test('bulk actions preserve existing rows and only count new repositories', () => {
  const all = selectAll(candidates, true);
  assert.deepEqual([...all], ['/demo/existing', '/demo/new']);
  assert.deepEqual(selectedPaths(candidates, all), ['/demo/new']);
  const cleared = selectAll(candidates, false);
  assert.deepEqual([...cleared], ['/demo/existing']);
  assert.deepEqual(selectedPaths(candidates, cleared), []);
});
