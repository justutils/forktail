import assert from 'node:assert/strict';
import test from 'node:test';
import { maskedUrl } from '../src/remotes-model.ts';

test('passwords and tokens in remote URLs are hidden', () => {
  assert.equal(maskedUrl('https://me:secret@host/r.git'), 'https://me:•••@host/r.git');
  assert.equal(maskedUrl('https://abcdefghijklmnopqrstuvwxyz@host/r.git'), 'https://•••@host/r.git');
  assert.equal(maskedUrl('ssh://git@host/r.git'), 'ssh://git@host/r.git');
  assert.equal(maskedUrl('git@host:org/r.git'), 'git@host:org/r.git');
});
