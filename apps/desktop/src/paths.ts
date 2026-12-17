/** Whether the folder `child` is below `parent`. Paths use `\` on Windows and `/` elsewhere. */
export function isInside(child: string, parent: string): boolean {
  return child.length > parent.length + 1 && child.startsWith(parent) && (child[parent.length] === '/' || child[parent.length] === '\\');
}

/** Earlier versions saved Windows paths as `\\?\C:\dir`; the app now uses `C:\dir`. */
export function withoutVerbatimPrefix<T extends string | null>(path: T): T {
  return (path && /^\\\\\?\\[A-Za-z]:\\/.test(path) ? path.slice(4) : path) as T;
}
