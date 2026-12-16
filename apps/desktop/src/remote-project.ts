/** Repositories registered without a clone have this prefix in place of a folder, followed by their https URL. */
const prefix = 'remote:';

export function isRemotePath(path: string | null | undefined): boolean {
  return !!path?.startsWith(prefix);
}

export function remoteUrl(path: string): string | undefined {
  return isRemotePath(path) ? path.slice(prefix.length) : undefined;
}

export type ProviderKey = 'github' | 'gitlab' | 'bitbucket';

/** The account key for a provider name as projects store it. */
export function providerKey(provider: string): ProviderKey | undefined {
  const key = provider.toLowerCase();
  return key === 'github' || key === 'gitlab' || key === 'bitbucket' ? key : undefined;
}
