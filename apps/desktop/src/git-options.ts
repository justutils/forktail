// Git preferences and how they translate into the actions understood by the backend.

import { t } from './i18n/index.ts';

export type PullStrategy = 'ff' | 'rebase' | 'merge';

export type GitSettings = {
  /** Drop remote-tracking references that no longer exist on the server when fetching. */
  pruneOnFetch: boolean;
  /** How Pull integrates incoming commits. */
  pullStrategy: PullStrategy;
  /** Stash local changes before Pull and restore them afterwards. */
  autoStash: boolean;
  /** Show the preview sheet before Pull and Push. */
  confirmSync: boolean;
  /** What to do once a commit has been created. */
  afterCommit: 'none' | 'push';
  /** Whether untracked files appear in the changes list. */
  untracked: 'show' | 'hide';
};

export const gitDefaults: GitSettings = {
  pruneOnFetch: false,
  pullStrategy: 'ff',
  autoStash: false,
  confirmSync: true,
  afterCommit: 'none',
  untracked: 'show',
};

const pullFlags: Record<PullStrategy, string> = { ff: '--ff-only', rebase: '--rebase', merge: '--no-rebase' };

/** Value sent with the `fetch` action. */
export function fetchValue(git: GitSettings) {
  return git.pruneOnFetch ? 'prune' : '';
}

/** Value sent with the `pull` action: the strategy, plus `-autostash` when requested. */
export function pullValue(git: GitSettings) {
  return git.pullStrategy + (git.autoStash ? '-autostash' : '');
}

/** Command line shown in the Git output log for a fetch. */
export function fetchCommand(git: GitSettings) {
  return git.pruneOnFetch ? 'git fetch --prune' : 'git fetch';
}

/** Command line shown in the Git output log for a pull. */
export function pullCommand(git: GitSettings) {
  return `git pull ${pullFlags[git.pullStrategy]}${git.autoStash ? ' --autostash' : ''}`;
}

/** Sentence for the pull preview sheet. */
export function pullDescription(git: GitSettings) {
  const plain = { ff: 'gitOptions.pull.ff', rebase: 'gitOptions.pull.rebase', merge: 'gitOptions.pull.merge' } as const;
  const stashed = { ff: 'gitOptions.pull.ffStash', rebase: 'gitOptions.pull.rebaseStash', merge: 'gitOptions.pull.mergeStash' } as const;
  return t((git.autoStash ? stashed : plain)[git.pullStrategy]);
}
