type Found = { path: string; relative_path: string };
/** Result of looking for repositories in one dropped item; `found` is null when it cannot be read (e.g. a file). */
export type Scan<T extends Found> = { folder: string; found: T[] | null };

/**
 * Dropped folders that are repositories are added right away; repositories found inside
 * other folders are left to choose; the rest is reported by name.
 */
export function planDrop<T extends Found>(scans: Scan<T>[]) {
  const direct: string[] = [];
  const nested = new Map<string, T>();
  const empty: string[] = [];
  for (const { folder, found } of scans) {
    const own = found?.find(item => item.relative_path === '');
    if (own) direct.push(own.path);
    else if (found?.length) for (const item of found) nested.set(item.path, item);
    else empty.push(folder.split(/[\\/]/).filter(Boolean).pop() ?? folder);
  }
  return { direct, nested: [...nested.values()].filter(item => !direct.includes(item.path)), empty };
}
