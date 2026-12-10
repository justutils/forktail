/** Hides the password (or token) written inside a URL, for lists and logs. */
export function maskedUrl(url: string) {
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)([^/@]+)@/i, (_match, scheme: string, login: string) => {
    const colon = login.indexOf(':');
    if (colon >= 0) return scheme + login.slice(0, colon) + ':•••@';
    // A bare user name is not secret; a bare token over HTTP is.
    return scheme + (/^https?:/i.test(scheme) && login.length > 20 ? '•••' : login) + '@';
  });
}
