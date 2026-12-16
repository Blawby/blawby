/** A rooted path belongs to this site; ambiguous browser destinations never do. */
export function isInternalRoute(url: string): boolean {
  return url.startsWith('/') && !url.startsWith('//') && !/[\\\s]/.test(url)
}

export function isSiteLink(value: string): boolean {
  if (isInternalRoute(value)) return true
  if (/[\\\s]/.test(value)) return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && Boolean(url.hostname) || ['mailto:', 'tel:'].includes(url.protocol) && Boolean(url.pathname)
  } catch { return false }
}

/** Never hand an unsupported stored scheme to a browser link. */
export function siteHref(value: string): string {
  return isSiteLink(value) ? value : ''
}
