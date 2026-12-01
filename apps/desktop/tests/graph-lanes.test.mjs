import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLayout } from '../src/graph-lanes.ts';

const place = commits => {
  const next = createLayout();
  return commits.map(([sha, ...parents]) => next({ sha, parents }));
};

test('a linear history stays in the first lane', () => {
  const rows = place([['c', 'b'], ['b', 'a'], ['a']]);
  assert.deepEqual(rows.map(row => row.column), [0, 0, 0]);
  assert.deepEqual(rows[2].outgoing, []);
});

test('a merge opens a lane for the second parent and closes it at the fork point', () => {
  // m merges f into main; f branched from a.
  const rows = place([['m', 'b', 'f'], ['f', 'a'], ['b', 'a'], ['a']]);
  assert.deepEqual(rows[0].outgoing.map(edge => edge.column), [0, 1]);
  assert.equal(rows[1].column, 1);
  assert.equal(rows[2].column, 0);
  assert.deepEqual(rows[2].through.map(edge => edge.column), [1]);
  assert.deepEqual(rows[3].incoming.map(edge => edge.column), [0, 1]);
  assert.equal(rows[3].column, 0);
  assert.notEqual(rows[1].color, rows[0].color);
});

test('a branch tip without children takes the first free lane', () => {
  const rows = place([['x', 'a'], ['y', 'a'], ['a']]);
  assert.equal(rows[0].column, 0);
  assert.equal(rows[1].column, 1);
  assert.deepEqual(rows[2].incoming.map(edge => edge.column), [0, 1]);
});

test('freed lanes are reused and every row reports its width', () => {
  const rows = place([['m', 'b', 'f'], ['f', 'a'], ['b', 'a'], ['a', 'z'], ['t', 'z'], ['z']]);
  assert.equal(rows[3].width, 2);
  assert.equal(rows[4].column, 1);
});
