import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moveNear, moveToGroup, sortedByName, withGroupOrder, withGroupsOrder } from '../src/project-order.ts';

test('moveNear puts the item before or after the target', () => {
  assert.deepEqual(moveNear(['a', 'b', 'c', 'd'], 'd', 'b', false), ['a', 'd', 'b', 'c']);
  assert.deepEqual(moveNear(['a', 'b', 'c', 'd'], 'a', 'c', true), ['b', 'c', 'a', 'd']);
  assert.deepEqual(moveNear(['a', 'b'], 'a', 'a', true), ['a', 'b']);
  assert.deepEqual(moveNear(['a', 'b'], 'a', 'zzz', true), ['a', 'b']);
});

test('sortedByName ignores case and orders numbers naturally', () => {
  assert.deepEqual(sortedByName(['utils-link', 'Env-config', 'app10', 'app2'], name => name), ['app2', 'app10', 'Env-config', 'utils-link']);
});

test('withGroupOrder keeps other groups in place', () => {
  const all = [
    { path: '1', group: 'A' }, { path: '2', group: 'B' }, { path: '3', group: 'A' }, { path: '4', group: 'B' }, { path: '5', group: 'A' },
  ];
  const result = withGroupOrder(all, 'A', ['5', '1', '3']);
  assert.deepEqual(result.map(item => item.path), ['5', '2', '1', '4', '3']);
});

test('withGroupsOrder moves whole groups and keeps their inner order', () => {
  const all = [{ path: '1', group: 'A' }, { path: '2', group: '' }, { path: '3', group: 'A' }, { path: '4', group: 'B' }];
  assert.deepEqual(withGroupsOrder(all, ['B', 'A', '']).map(item => item.path), ['4', '1', '3', '2']);
});

test('moveToGroup moves a repository between groups keeping the group order', () => {
  const all = [{ path: '1', group: 'A' }, { path: '2', group: 'B' }, { path: '3', group: 'B' }, { path: '4', group: 'C' }];
  const view = list => list.map(item => item.path + item.group);
  assert.deepEqual(view(moveToGroup(all, '4', 'B', '2', true)), ['1A', '2B', '4B', '3B']);
  assert.deepEqual(view(moveToGroup(all, '3', 'A')), ['1A', '3A', '2B', '4C']);
  // The only repository of a group leaves it; moving the first one does not reorder groups.
  assert.deepEqual(view(moveToGroup(all, '1', 'C', '4')), ['2B', '3B', '1C', '4C']);
  assert.deepEqual(view(moveToGroup(all, '2', 'C', '4', true)), ['1A', '3B', '4C', '2C']);
  assert.equal(moveToGroup(all, '2', 'B', '2'), all);
});
