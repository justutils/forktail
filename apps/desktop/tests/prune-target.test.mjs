import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { profiles, prune, superseded } from '../scripts/prune-target.mjs';

const daysAgo = days => new Date(Date.now() - days * 24 * 60 * 60 * 1000);

function target(t) {
  const root = mkdtempSync(join(tmpdir(), 'forktail-prune-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function profile(root, name) {
  const path = join(root, name);
  mkdirSync(join(path, 'build'), { recursive: true });
  writeFileSync(join(path, '.cargo-build-lock'), '');
  return path;
}

function unit(path, name, { read, written = read }) {
  const folder = join(path, 'build', name);
  mkdirSync(join(folder, 'fingerprint'), { recursive: true });
  mkdirSync(join(folder, 'out'));
  writeFileSync(join(folder, 'out', 'artifact'), 'content');
  const file = join(folder, 'fingerprint', 'lib');
  writeFileSync(file, 'hash');
  utimesSync(file, daysAgo(read), daysAgo(written));
  return folder;
}

test('deletes only versions unused for longer than the limit', t => {
  const debug = profile(target(t), 'debug');
  const old = unit(debug, 'serde/old', { read: 5 });
  const reused = unit(debug, 'serde/reused', { read: 0, written: 40 });
  const recent = unit(debug, 'serde/recent', { read: 2 });

  assert.deepEqual(superseded(debug, 3), [old]);
  assert.deepEqual(prune(debug, { days: 3, dryRun: true }), { count: 1, bytes: 11 });
  assert.ok(existsSync(old));

  prune(debug, { days: 3, dryRun: false });
  assert.deepEqual([old, reused, recent].map(existsSync), [false, true, true]);
});

test('keeps the latest build after a long break', t => {
  const debug = profile(target(t), 'debug');
  unit(debug, 'serde/a', { read: 60 });
  unit(debug, 'url/b', { read: 60.5 });
  assert.deepEqual(superseded(debug, 3), []);
});

test('prunes incremental data together with old units', t => {
  const debug = profile(target(t), 'debug');
  unit(debug, 'forktail/a', { read: 0 });
  const old = join(debug, 'incremental', 'forktail-old');
  const current = join(debug, 'incremental', 'forktail-current');
  for (const path of [old, current]) mkdirSync(path, { recursive: true });
  utimesSync(old, daysAgo(9), daysAgo(9));
  assert.deepEqual(superseded(debug, 3), [old]);
});

test('looks at each profile separately and ignores other folders', t => {
  const root = target(t);
  const debug = profile(root, 'debug');
  const release = profile(root, 'release');
  const cross = profile(root, 'x86_64-unknown-linux-gnu/release');
  mkdirSync(join(root, 'standalone'));
  unit(debug, 'serde/a', { read: 0 });
  unit(release, 'serde/a', { read: 30 });

  assert.deepEqual(profiles(root).sort(), [cross, debug, release].sort());
  assert.deepEqual(superseded(release, 3), []);
  assert.deepEqual(profiles(join(root, 'missing')), []);
});

test('leaves the older Cargo layout alone', t => {
  const debug = profile(target(t), 'debug');
  mkdirSync(join(debug, 'build', 'serde-1234', 'out'), { recursive: true });
  mkdirSync(join(debug, 'incremental', 'forktail-old'), { recursive: true });
  utimesSync(join(debug, 'incremental', 'forktail-old'), daysAgo(90), daysAgo(90));
  assert.deepEqual(superseded(debug, 3), []);
});
