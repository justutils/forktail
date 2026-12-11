import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mascotPose } from '../src/mascot.ts';

test('ordinary days can select each of the four poses', () => {
  const thursday = new Date(2026, 11, 10);
  assert.deepEqual([0, 0.25, 0.5, 0.75].map(random => mascotPose(thursday, random)), [
    'posa-1', 'posa-2', 'posa-3', 'posa-4',
  ]);
});

test('Friday uses the tired pose outside Christmas week', () => {
  assert.equal(mascotPose(new Date(2026, 11, 11), 0), 'venerdi');
});

test('Christmas week includes both boundaries and takes priority on Friday', () => {
  for (const day of [22, 25, 28]) {
    assert.equal(mascotPose(new Date(2026, 11, day), 0), 'natale');
  }
  for (const day of [21, 29]) {
    assert.equal(mascotPose(new Date(2026, 11, day), 0), 'posa-1');
  }
});
