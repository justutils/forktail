import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isFolderName, joinPath, repositoryName } from '../src/clone-target.ts';

test('the folder name comes from the last segment of any URL form', () => {
  assert.equal(repositoryName('https://github.com/me/app.git'), 'app');
  assert.equal(repositoryName('https://gitlab.com/group/sub/tool/'), 'tool');
  assert.equal(repositoryName('git@bitbucket.org:team/lib.git'), 'lib');
  assert.equal(repositoryName('  https://github.com/me/my.app  '), 'my.app');
  assert.equal(repositoryName('/srv/git/local.git'), 'local');
  assert.equal(repositoryName('https://github.com/'), '');
  assert.equal(repositoryName(''), '');
});

test('only a single folder name is accepted', () => {
  assert.equal(isFolderName('app'), true);
  assert.equal(isFolderName(''), false);
  assert.equal(isFolderName('..'), false);
  assert.equal(isFolderName('a/b'), false);
  assert.equal(isFolderName('a\\b'), false);
});

test('joinPath keeps the separator of the parent and never doubles it', () => {
  assert.equal(joinPath('/home/me/code', 'app'), '/home/me/code/app');
  assert.equal(joinPath('/home/me/code/', 'app'), '/home/me/code/app');
  assert.equal(joinPath('C:\\Users\\me', 'app'), 'C:\\Users\\me\\app');
  assert.equal(joinPath('C:\\Users\\me\\', 'app'), 'C:\\Users\\me\\app');
});
