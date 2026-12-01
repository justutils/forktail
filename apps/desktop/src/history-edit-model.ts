// Pure model of the history editor: no DOM, so it can be tested with node.

export type EditCommit = { sha: string; subject: string; message: string; author: string; date: number };
export type EditItem = {
  sha: string;
  removed: boolean;
  /** Commits folded into this one, oldest first. */
  combined: string[];
  /** New message, when changed by the user or by combining. */
  message?: string;
  /** The user typed the message (as opposed to the automatic combined text). */
  edited?: boolean;
};
/** Items newest first, like the history list. */
export type EditState = EditItem[];
export type EditStep = { sha: string; combined: string[]; message?: string };

export function initialState(commits: EditCommit[]): EditState {
  return commits.map(commit => ({ sha: commit.sha, removed: false, combined: [] }));
}

function lookup(commits: EditCommit[]) {
  return new Map(commits.map((commit, index) => [commit.sha, { commit, index }]));
}

export function messageOf(item: EditItem, commits: EditCommit[]) {
  return item.message ?? lookup(commits).get(item.sha)?.commit.message ?? '';
}

/** Moves the item one row up (newer, delta -1) or down (older, delta +1). */
export function move(state: EditState, index: number, delta: -1 | 1): EditState {
  return moveTo(state, index, index + delta);
}

export function moveTo(state: EditState, from: number, to: number): EditState {
  if (to < 0 || to >= state.length || from === to) return state;
  const next = [...state];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/** Index of the older commit that `index` would be combined into, if any. */
export function combineTarget(state: EditState, index: number) {
  if (state[index]?.removed) return -1;
  for (let target = index + 1; target < state.length; target++) if (!state[target].removed) return target;
  return -1;
}

const automatic = /^(fixup|squash|amend)! /;

/** Folds the item into the next older commit, keeping both messages. */
export function combine(state: EditState, index: number, commits: EditCommit[]): EditState {
  const target = combineTarget(state, index);
  if (target < 0) return state;
  const order = lookup(commits);
  const folded = state[index];
  const into = state[target];
  const combined = [...into.combined, folded.sha, ...folded.combined]
    .sort((a, b) => order.get(b)!.index - order.get(a)!.index);
  const extra = messageOf(folded, commits);
  const message = automatic.test(extra) ? messageOf(into, commits) : messageOf(into, commits).trimEnd() + '\n\n' + extra;
  const next = state.map((item, position) => position === target ? { ...into, combined, message, edited: into.edited } : item);
  next.splice(index, 1);
  return next;
}

/** Splits a combined commit back into its original commits, placed right above it. */
export function separate(state: EditState, index: number): EditState {
  const item = state[index];
  if (!item?.combined.length) return state;
  const restored = [...item.combined].reverse().map(sha => ({ sha, removed: false, combined: [] }));
  const next = [...state];
  next.splice(index, 1, ...restored, { ...item, combined: [], message: item.edited ? item.message : undefined });
  return next;
}

export function toggleRemoved(state: EditState, index: number): EditState {
  return state.map((item, position) => position === index ? { ...item, removed: !item.removed } : item);
}

export function setMessage(state: EditState, index: number, message: string, commits: EditCommit[]): EditState {
  const original = lookup(commits).get(state[index].sha)?.commit.message;
  return state.map((item, position) => {
    if (position !== index) return item;
    const unchanged = message === original && !item.combined.length;
    return { ...item, message: unchanged ? undefined : message, edited: !unchanged };
  });
}

function longestIncreasing(values: number[]) {
  const best: number[] = [];
  for (const value of values) {
    let low = 0, high = best.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (best[middle] < value) low = middle + 1; else high = middle;
    }
    best[low] = value;
  }
  return best.length;
}

export function summarize(state: EditState, commits: EditCommit[]) {
  const order = lookup(commits);
  const kept = state.filter(item => !item.removed);
  const removed = state.filter(item => item.removed).reduce((total, item) => total + 1 + item.combined.length, 0);
  const combined = kept.reduce((total, item) => total + item.combined.length, 0);
  const edited = kept.filter(item => item.edited).length;
  const positions = kept.map(item => order.get(item.sha)!.index);
  const moved = positions.length - longestIncreasing(positions);
  return { before: commits.length, after: kept.length, edited, combined, removed, moved, changed: edited + combined + removed + moved > 0 };
}

/** Steps for the backend, oldest first. Removed items (and what they hold) are dropped. */
export function toSteps(state: EditState): EditStep[] {
  return state.filter(item => !item.removed).reverse().map(item => ({
    sha: item.sha,
    combined: item.combined,
    ...(item.message !== undefined ? { message: item.message } : {}),
  }));
}
