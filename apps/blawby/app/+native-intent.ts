import { clearInitialURL, unwrapDevLaunchURL } from 'expo-linking'
import { isTeamNotificationReference } from '../../../shared/auth/invitation'
import { isDashboardAppPath } from '../../../shared/auth/return-target'
import { selectedNightsEntryAddress } from '../../../shared/business-calendar'
import { dashboardRedirect, isDashboardPath, resolveDashboardRoute } from '../../../shared/dashboard-route'
import { authClient } from '../src/auth'

const apiOrigin = process.env.EXPO_PUBLIC_API_BASE_URL?.replace(/\/$/, '')
const dashboardLink = /^(?:(https:\/\/[^/?#]+)\/|(?:blawby|krabiclaw):\/\/\/?)(dashboard(?=[/?#]|$)[^#]*)/i
const webLink = /^\s*(?:https?:|\/\/)/i

// Stripe and Airbnb return to these addresses to end an auth session that WebBrowser is waiting on. Android also hands the address to the app,
// so the router lets it go instead of opening it as a screen.
const sessionReturns = ['blawby://billing/', 'krabiclaw://airbnb/callback']

let openDashboardLink: ((path: string) => Promise<boolean>) | undefined
let launchDashboardPath: string | undefined

export function takeLaunchDashboardPath() {
  const path = launchDashboardPath
  launchDashboardPath = undefined
  return path
}

export function handleDashboardLinks(open: NonNullable<typeof openDashboardLink>) {
  openDashboardLink = open
  return () => { if (openDashboardLink === open) openDashboardLink = undefined }
}

/** Only a focused dashboard visit takes over link handling. Boot and auth links stay with Expo Router. */
export function followWarmDashboardLink(path: string) {
  return openDashboardLink?.(path)
}

export function validInvitationId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id)
}

export function nativeInvitationRoute(id: string) {
  return '/invitation?id=' + encodeURIComponent(id)
}

function teamNotificationRoute(reference: unknown) {
  return isTeamNotificationReference(reference) ? '/invitation?delivery_ref=' + reference : '/invitation'
}

/** Resolve dashboard links for this build. A bare dashboard entry uses the session landing (null). */
function linkedDashboardPath(url: string) {
  const match = url.match(dashboardLink)
  if (!match || (match[1] && match[1].toLowerCase() !== apiOrigin)) return
  let path = '/' + match[2]
  const pathname = path.split('?', 1)[0]!.replace(/\/$/, '')
  if (pathname === '/dashboard') return null
  if (!isDashboardPath(pathname) || pathname.includes('\\')) return
  // Better Auth consumes the cookie on the original Linking event. It never belongs in router history.
  const query = new URLSearchParams(path.split('?')[1])
  if (query.has('cookie')) {
    query.delete('cookie')
    path = pathname + (query.size ? '?' + query : '')
  }
  const destination = dashboardRedirect(path) ?? path
  if (isDashboardAppPath(pathname) || resolveDashboardRoute(destination)) return selectedNightsEntryAddress(destination)
}

export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }) {
  if (!initial) clearInitialURL()
  const linked = linkedDashboardPath(path)
  if (linked !== undefined) {
    if (initial) {
      launchDashboardPath = linked ?? undefined
      clearInitialURL()
      return '/'
    }
    const destination = linked && isDashboardAppPath(linked)
      ? '/?' + new URLSearchParams({ redirect: linked })
      : linked ?? '/'
    const opened = followWarmDashboardLink(destination)
    if (opened) return opened.then(() => null)
    // The landing route is protected until sign-in. Keep the link through auth callbacks and leave invitation navigation to Expo Router.
    if (!authClient.$store.atoms.session?.get().data) {
      launchDashboardPath = linked ?? undefined
      return null
    }
    return destination
  }
  const emailLink = /^(https:\/\/[^/?#]+)\/(accept-invitation|auth\/team-notification)(?=[/?#]|$)/.exec(path)
  if (emailLink) {
    if (emailLink[1] !== apiOrigin) return initial ? '/' : null
    const id = /^\/([^/?#]+)(?:\?[^#]*)?$/.exec(path.slice(emailLink[0].length))?.[1]
    if (emailLink[2] === 'auth/team-notification') return teamNotificationRoute(id)
    return validInvitationId(id) ? nativeInvitationRoute(id) : '/invitation'
  }
  const prefix = /^(?:blawby|krabiclaw):\/\/invitation(?=[/?#]|$)/.exec(path)
  if (prefix) {
    const query = /^\/?\?([^#]*)$/.exec(path.slice(prefix[0].length))
    const params = new URLSearchParams(query?.[1])
    const [id, repeated] = params.getAll('id')
    const delivery = params.get('delivery_ref')
    if (params.size === 1 && delivery !== null) return teamNotificationRoute(delivery)
    if (repeated === undefined && validInvitationId(id)) return nativeInvitationRoute(id)
    return '/invitation'
  }
  // Expo Router drops the origin from web URLs it receives here.
  if (webLink.test(path) || dashboardLink.test(path) || sessionReturns.some(address => path.startsWith(address)) || webLink.test(unwrapDevLaunchURL(path))) {
    return initial ? '/' : null
  }
  return path
}
