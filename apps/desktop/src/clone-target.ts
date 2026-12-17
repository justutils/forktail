/** Folder name `git clone` would pick for `url`: the last path segment, without `.git`. */
export function repositoryName(url: string): string {
  const trimmed = url.trim().replace(/[/\\]+$/, '').replace(/\.git$/i, '');
  if (/^[a-z][\w+.-]*:\/\/[^/]*$/i.test(trimmed)) return '';
  const name = trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'), trimmed.lastIndexOf(':')) + 1);
  return /^[\w.-]+$/.test(name) && !/^\.+$/.test(name) ? name : '';
}

/** Whether `name` is a single folder name, never a path. */
export function isFolderName(name: string): boolean {
  return name !== '' && !/[/\\]/.test(name) && !/^\.+$/.test(name);
}

/** `parent` plus `name`, with the separator the parent already uses. */
export function joinPath(parent: string, name: string): string {
  const separator = parent.includes('\\') && !parent.includes('/') ? '\\' : '/';
  return parent.replace(/[/\\]+$/, '') + separator + name;
}
