/**
 * Whether a link belongs to this site, and so takes the visitor's locale. An
 * absolute URL belongs to someone else and is left exactly as it was written —
 * running it through `localePath` produced `/th/https://example.com`.
 */
export function isInternalRoute(url: string): boolean {
  // `//example.com` is an absolute URL wearing a leading slash: the browser
  // reads it as a host, so localizing it would send the visitor to
  // `/th//example.com` and, unlocalized, straight off the site.
  return url.startsWith('/') && !url.startsWith('//') && !/[\\\s]/.test(url)
}

