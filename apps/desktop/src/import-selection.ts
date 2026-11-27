type Row = { path: string; imported: boolean };

export function selectAll(rows: Row[], selected: boolean): Set<string> {
  return new Set(rows.filter(row => row.imported || selected).map(row => row.path));
}

export function selectedPaths(rows: Row[], checked: Set<string>): string[] {
  return rows.filter(row => !row.imported && checked.has(row.path)).map(row => row.path);
}
