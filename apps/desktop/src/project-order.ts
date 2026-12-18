// Ordering of the repositories inside a group. No DOM, so node can test it.

import { locale } from './i18n/index.ts';

/** `items` with `moved` taken out and put before (or after) `target`. */
export function moveNear<T>(items: T[], moved: T, target: T, after: boolean): T[] {
  if (moved === target) return items;
  const rest = items.filter(item => item !== moved);
  const at = rest.indexOf(target);
  if (at < 0) return items;
  rest.splice(after ? at + 1 : at, 0, moved);
  return rest;
}

/** Alphabetical order by name, ignoring case and accents. */
export function sortedByName<T>(items: T[], name: (item: T) => string): T[] {
  return [...items].sort((a, b) => name(a).localeCompare(name(b), locale(), { sensitivity: 'base', numeric: true }));
}

/**
 * Full list with the paths of `group` replaced, slot by slot, by `order`:
 * other groups keep their positions.
 */
export function withGroupOrder<T extends { path: string; group: string }>(all: T[], group: string, order: string[]): T[] {
  const byPath = new Map(all.filter(item => item.group === group).map(item => [item.path, item]));
  const queue = order.map(path => byPath.get(path)).filter((item): item is T => !!item);
  return all.map(item => (item.group === group ? queue.shift() ?? item : item));
}

/** Full list with whole groups placed in the order of `groups`; inside a group nothing changes. */
export function withGroupsOrder<T extends { group: string }>(all: T[], groups: string[]): T[] {
  return [...all].sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group));
}

/**
 * Full list with `path` moved into `group`, before or after `target` (at the end of the group without one).
 * Groups keep their order; one left empty disappears.
 */
export function moveToGroup<T extends { path: string; group: string }>(all: T[], path: string, group: string, target?: string, after = false): T[] {
  const moved = all.find(item => item.path === path);
  if (!moved || target === path) return all;
  const groups = [...new Set(all.map(item => item.group))];
  const rest = all.filter(item => item !== moved);
  let at = rest.findIndex(item => item.path === target);
  if (at < 0) {
    const last = rest.map(item => item.group).lastIndexOf(group);
    at = last < 0 ? rest.length : last + 1;
  } else if (after) at++;
  rest.splice(at, 0, { ...moved, group });
  return withGroupsOrder(rest, groups);
}
