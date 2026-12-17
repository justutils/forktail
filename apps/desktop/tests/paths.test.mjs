import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isInside, withoutVerbatimPrefix } from '../src/paths.ts';

test('isInside accepts both separators and not a sibling with the same prefix', () => {
  assert.equal(isInside('C:\\repo\\lib\\sub', 'C:\\repo\\lib'), true);
  assert.equal(isInside('/home/me/repo/lib', '/home/me/repo'), true);
  assert.equal(isInside('C:\\repo\\library', 'C:\\repo\\lib'), false);
  assert.equal(isInside('/home/me/repo', '/home/me/repo'), false);
});

test('withoutVerbatimPrefix turns saved Windows paths into the plain form', () => {
  assert.equal(withoutVerbatimPrefix('\\\\?\\C:\\Users\\me\\repo'), 'C:\\Users\\me\\repo');
  assert.equal(withoutVerbatimPrefix('C:\\Users\\me'), 'C:\\Users\\me');
  assert.equal(withoutVerbatimPrefix('/home/me'), '/home/me');
  assert.equal(withoutVerbatimPrefix(null), null);
});
