/** A rooted path belongs to this site; ambiguous browser destinations never do. */
export function isInternalRoute(url: string): boolean {
  return url.startsWith('/') && !url.startsWith('//') && !/[\\\s]/.test(url)
}

export function isSiteLink(value: string): boolean {
  if (isInternalRoute(value) || value.startsWith('#') && !/[\\\s]/.test(value)) return true
  if (value.includes('\\')) return false
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) && Boolean(url.hostname) || ['mailto:', 'tel:', 'sms:'].includes(url.protocol) && Boolean(url.pathname)
  } catch { return false }
}

/** Preserve stored destinations verbatim, rejecting only executable/local-file schemes. */
export function siteHref(value: string): string {
  const decoded = value.replace(/&#(?:x([0-9a-f]+)|(\d+));?/gi, (_, hex, decimal) => {
    const code = Number.parseInt(hex ?? decimal, hex ? 16 : 10)
    return code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd'
  }).replace(/&(colon|Tab|NewLine);/g, (_, name: 'colon' | 'Tab' | 'NewLine') => ({ colon: ':', Tab: '\t', NewLine: '\n' })[name]!)
  // eslint-disable-next-line no-control-regex -- browser protocol obfuscation
  const protocol = decoded.replace(/[\u0000-\u0020\u007f-\u009f\s]+/g, '')
  return /^(javascript|data|vbscript|file):/i.test(protocol) ? '' : value
}
