// Deletes superseded Cargo artifacts, which Cargo itself never removes from src-tauri/target.
// Runs before every `npm run tauri`. By hand: npm run prune-target -- [--dry-run] [--days 3]
//
// Cargo reads the fingerprint of every unit in a build, even when nothing is recompiled, so the access time of
// target/<profile>/build/<package>/<hash>/fingerprint tells when that version was last used. Ages are measured from the
// latest build of the profile, not from today: a build left alone for weeks is kept whole.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DAY = 24 * 60 * 60 * 1000;
const BUSY = 75;
const self = fileURLToPath(import.meta.url);

const folders = path => existsSync(path)
  ? readdirSync(path, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => join(path, entry.name))
  : [];

/** Profile folders that use Cargo's per-package layout, such as target/debug or target/<triple>/release. */
export function profiles(target) {
  return folders(target)
    .flatMap(path => [path, ...folders(path)])
    .filter(path => existsSync(join(path, '.cargo-build-lock')) && existsSync(join(path, 'build')));
}

function lastUse(folder) {
  const times = readdirSync(folder).map(name => statSync(join(folder, name))).map(stat => Math.max(stat.atimeMs, stat.mtimeMs));
  return Math.max(0, ...times);
}

/** Artifacts last used more than `days` before the latest build of the profile. */
export function superseded(profile, days) {
  const units = folders(join(profile, 'build'))
    .flatMap(folders)
    .filter(path => existsSync(join(path, 'fingerprint')))
    .map(path => ({ path, used: lastUse(join(path, 'fingerprint')) }));
  if (!units.length) return [];
  const limit = units.reduce((latest, unit) => Math.max(latest, unit.used), 0) - days * DAY;
  const incremental = folders(join(profile, 'incremental')).map(path => ({ path, used: statSync(path).mtimeMs }));
  return [...units, ...incremental].filter(entry => entry.used < limit).map(entry => entry.path);
}

/** Whether reading a file updates its access time: not so on file systems mounted with noatime. */
export function recordsAccess(folder) {
  const probe = join(folder, `.access-probe-${process.pid}`);
  const old = new Date(Date.now() - 3 * DAY);
  try {
    writeFileSync(probe, 'x');
    utimesSync(probe, old, old);
    readFileSync(probe);
    return statSync(probe).atimeMs > old.getTime() + DAY;
  } finally {
    rmSync(probe, { force: true });
  }
}

function size(path) {
  const stat = lstatSync(path);
  if (!stat.isDirectory()) return stat.nlink > 1 ? 0 : stat.size;
  return readdirSync(path).reduce((total, name) => total + size(join(path, name)), 0);
}

export function prune(profile, { days, dryRun }) {
  const paths = superseded(profile, days);
  const bytes = paths.reduce((total, path) => total + size(path), 0);
  if (!dryRun) for (const path of paths) rmSync(path, { recursive: true, force: true });
  return { count: paths.length, bytes };
}

function main(args) {
  const value = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
  const dryRun = args.includes('--dry-run');
  const days = Number(value('--days') ?? 3);
  // Access times can be a day behind (relatime), so a shorter limit could delete artifacts still in use.
  if (!(days >= 2)) throw new Error('--days must be at least 2');

  const locked = value('--locked-profile');
  if (locked) {
    const { count, bytes } = prune(locked, { days, dryRun });
    if (count) {
      console.log(`${dryRun ? 'Would delete' : 'Deleted'} ${count} old build folders (${(bytes / 1e9).toFixed(1)} GB) from ${locked}`);
    }
    return;
  }

  const target = value('--target') ?? process.env.CARGO_TARGET_DIR ?? join(dirname(self), '..', 'src-tauri', 'target');
  for (const profile of profiles(target)) {
    if (!recordsAccess(profile)) {
      console.log(`Old builds kept: the file system of ${profile} does not record access times`);
      continue;
    }
    // Hold the lock Cargo takes while building, so a running build never loses its files.
    const options = ['--days', String(days), ...(dryRun ? ['--dry-run'] : [])];
    const run = spawnSync(
      'flock',
      ['-n', '-E', String(BUSY), join(profile, '.cargo-build-lock'), process.execPath, self, '--locked-profile', profile, ...options],
      { stdio: 'inherit' },
    );
    if (run.error?.code === 'ENOENT') return; // flock is not available, as on macOS and Windows
    if (run.status === BUSY) console.log(`Old builds kept: Cargo is using ${profile}`);
    else if (run.status !== 0) console.warn(`Could not delete old builds from ${profile}`);
  }
}

if (process.argv[1] === self) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    // Cleaning up must never stop a build.
    console.warn(`Old builds not pruned: ${error.message}`);
  }
}
