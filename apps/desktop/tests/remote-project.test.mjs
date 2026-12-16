import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isRemotePath, remoteUrl, providerKey } from '../src/remote-project.ts';

test('remote paths are recognised and give back their URL', () => {
  assert.equal(isRemotePath('remote:https://github.com/me/app'), true);
  assert.equal(isRemotePath('/home/me/app'), false);
  assert.equal(isRemotePath(undefined), false);
  assert.equal(remoteUrl('remote:https://gitlab.com/g/sub/tool'), 'https://gitlab.com/g/sub/tool');
  assert.equal(remoteUrl('/home/me/app'), undefined);
});

test('providerKey maps project providers to account keys', () => {
  assert.equal(providerKey('GitHub'), 'github');
  assert.equal(providerKey('GitLab'), 'gitlab');
  assert.equal(providerKey('Bitbucket'), 'bitbucket');
  assert.equal(providerKey('Git'), undefined);
});
