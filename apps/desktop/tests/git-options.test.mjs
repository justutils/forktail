import { test } from 'node:test';
import assert from 'node:assert/strict';
// The sentence for the pull sheet is checked in Italian, whatever the language of the machine.
globalThis.localStorage = { getItem: () => '{"language":"it"}' };
const { gitDefaults, fetchValue, pullValue, fetchCommand, pullCommand, pullDescription } = await import('../src/git-options.ts');

test('defaults reproduce the previous behaviour', () => {
  assert.equal(fetchValue(gitDefaults), '');
  assert.equal(pullValue(gitDefaults), 'ff');
  assert.equal(fetchCommand(gitDefaults), 'git fetch');
  assert.equal(pullCommand(gitDefaults), 'git pull --ff-only');
});

test('prune adds the flag to the fetch', () => {
  const git = { ...gitDefaults, pruneOnFetch: true };
  assert.equal(fetchValue(git), 'prune');
  assert.equal(fetchCommand(git), 'git fetch --prune');
});

test('pull value and command follow strategy and autostash', () => {
  const git = { ...gitDefaults, pullStrategy: 'rebase', autoStash: true };
  assert.equal(pullValue(git), 'rebase-autostash');
  assert.equal(pullCommand(git), 'git pull --rebase --autostash');
  assert.equal(pullCommand({ ...gitDefaults, pullStrategy: 'merge' }), 'git pull --no-rebase');
  assert.equal(pullDescription(git), 'con rebase, con stash automatico');
});
