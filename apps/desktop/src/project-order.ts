// Ordering of the repositories inside a group. No DOM, so node can test it.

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
  return [...items].sort((a, b) => name(a).localeCompare(name(b), 'it', { sensitivity: 'base', numeric: true }));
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
