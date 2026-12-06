const AUTH_SESSION_PATHS = new Set(['/airbnb/callback'])

/**
 * Keep Expo Router from navigating to an unmatched route when Android Custom Tabs
 * (or iOS ASWebAuthenticationSession) returns to the app's custom URL scheme for an
 * in-flight WebBrowser.openAuthSessionAsync flow (Airbnb OAuth, Stripe billing, Better Auth).
 */
export function resolveNativeIntentPath(path: string, initial: boolean): string | null {
  try {
    const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(path)
    const url = new URL(path, 'blawby://app')
    const rawRoute = hasScheme && (url.protocol === 'blawby:' || url.protocol === 'krabiclaw:')
      ? `/${url.hostname}${url.pathname === '/' ? '' : url.pathname}`
      : url.pathname
    const normalized = rawRoute.replace(/\/+$/, '') || '/'
    const isAuthCallback = AUTH_SESSION_PATHS.has(normalized)
      || normalized === '/billing'
      || normalized.startsWith('/billing/')
      || (normalized === '/' && url.searchParams.has('cookie'))
    if (isAuthCallback) return initial ? '/' : null
    return path
  } catch {
    return path
  }
}

export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string | null {
  return resolveNativeIntentPath(path, initial)
}
