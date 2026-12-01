import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState, move, combine, combineTarget, separate, toggleRemoved, setMessage, summarize, toSteps } from '../src/history-edit-model.ts';

// Newest first, like the editor list.
const commits = ['e', 'd', 'c', 'b', 'a'].map(sha => ({ sha, subject: sha.toUpperCase(), message: sha.toUpperCase(), author: 'Ada', date: 0 }));

test('an untouched state reproduces the original history', () => {
  const state = initialState(commits);
  assert.equal(summarize(state, commits).changed, false);
  assert.deepEqual(toSteps(state).map(step => step.sha), ['a', 'b', 'c', 'd', 'e']);
});

test('combining folds a commit into the next older one and keeps both messages', () => {
  const state = combine(initialState(commits), 1, commits); // d into c
  assert.deepEqual(state.map(item => item.sha), ['e', 'c', 'b', 'a']);
  assert.deepEqual(state[1].combined, ['d']);
  assert.equal(state[1].message, 'C\n\nD');
  const steps = toSteps(state);
  assert.deepEqual(steps.find(step => step.sha === 'c'), { sha: 'c', combined: ['d'], message: 'C\n\nD' });
  const summary = summarize(state, commits);
  assert.equal(summary.after, 4);
  assert.equal(summary.combined, 1);
  assert.equal(summary.edited, 0);
  assert.deepEqual(separate(state, 1).map(item => item.sha), ['e', 'd', 'c', 'b', 'a']);
});

test('combining skips removed commits and the oldest commit has no target', () => {
  let state = toggleRemoved(initialState(commits), 2); // remove c
  assert.equal(combineTarget(state, 1), 3);
  assert.equal(combineTarget(state, 4), -1);
  state = combine(state, 1, commits); // d into b
  assert.deepEqual(state.find(item => item.sha === 'b').combined, ['d']);
  assert.deepEqual(toSteps(state).map(step => step.sha), ['a', 'b', 'e']);
  assert.equal(summarize(state, commits).removed, 1);
});

test('moves and message edits are counted', () => {
  let state = move(initialState(commits), 0, 1); // e below d
  state = setMessage(state, 2, 'New C', commits);
  const summary = summarize(state, commits);
  assert.equal(summary.moved, 1);
  assert.equal(summary.edited, 1);
  assert.deepEqual(toSteps(state).map(step => step.sha), ['a', 'b', 'c', 'e', 'd']);
  assert.equal(toSteps(state)[2].message, 'New C');
  assert.equal(setMessage(state, 2, 'C', commits)[2].message, undefined);
});
