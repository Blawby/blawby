// Stripe and Airbnb return to these addresses to end an auth session that WebBrowser is waiting on. Android also hands the address to the app,
// so the router lets it go instead of opening it as a screen.
const sessionReturns = ['blawby://billing/', 'krabiclaw://airbnb/callback']

export function validInvitationId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id)
}

export function nativeInvitationRoute(id: string) {
  return '/invitation?id=' + encodeURIComponent(id)
}

export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }) {
  const prefix = /^(?:blawby|krabiclaw):\/\/invitation(?=[/?#]|$)/.exec(path)
  if (prefix) {
    const query = /^\/?\?([^#]*)$/.exec(path.slice(prefix[0].length))
    const [id, repeated] = new URLSearchParams(query?.[1]).getAll('id')
    if (repeated === undefined && validInvitationId(id)) return nativeInvitationRoute(id)
    return '/invitation'
  }
  if (!sessionReturns.some(address => path.startsWith(address))) return path
  return initial ? '/' : null
}
