import { logGit } from './output';
import { settings } from './settings';

/** Switching back and forth between repositories does not fetch again within this time. */
const pause = 60_000;
const fetched = new Map<string, number>();
let shown: string | undefined;

/**
 * Fetches a repository and its submodules when it gets selected, also at startup.
 * History, counters and badges update through the `git-operation` event sent by `logGit`.
 */
export function fetchOnOpen(path: string | undefined) {
  // Redraws of the same repository (and the empty one in between) are not a new selection.
  if (!path || path === shown) return;
  shown = path;
  if (!settings().fetchOnOpen || Date.now() - (fetched.get(path) ?? 0) < pause) return;
  fetched.set(path, Date.now());
  const prune = settings().git.pruneOnFetch;
  // Failures (offline, missing credentials) stay in the Git output log.
  void logGit(path, 'git fetch --recurse-submodules' + (prune ? ' --prune' : ''), 'git_action',
    { path, action: 'fetch', value: prune ? 'all-prune' : 'all' }).catch(() => {});
}
