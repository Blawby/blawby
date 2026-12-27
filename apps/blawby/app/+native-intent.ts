import { clearInitialURL } from 'expo-linking'
import { Platform } from 'react-native'
import { isTeamNotificationReference } from '../../../shared/auth/invitation'
import { selectedNightsEntryAddress } from '../../../shared/business-calendar'
import { dashboardRedirect } from '../../../shared/dashboard-route'

// Stripe and Airbnb return to these addresses to end an auth session that WebBrowser is waiting on. Android also hands the address to the app,
// so the router lets it go instead of opening it as a screen.
const sessionReturns = ['blawby://billing/', 'krabiclaw://airbnb/callback']

let openDashboardLink: ((path: string) => Promise<boolean>) | undefined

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

/** The dashboard address a link to the app opens, as the website answers it, by Blawby's scheme or the website's address; nothing for any other link. */
export function linkedDashboardPath(url: string | null) {
  const path = url && /^(?:(?:blawby|krabiclaw):\/\/|https:\/\/(?:staging\.)?blawby\.com\/)(dashboard(?:[/?]|$)[^#]*)/.exec(url)?.[1]
  return path ? selectedNightsEntryAddress(dashboardRedirect('/' + path) ?? '/' + path) : undefined
}

export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }) {
  // Expo keeps the latest link as the app's linking address. The router takes a link that reaches the running app, so the landing
  // (app/index.tsx) only ever reads the one that started it.
  if (!initial) clearInitialURL()
  // A dashboard link that starts the app opens where the app lands (app/index.tsx), which follows it once someone is signed in.
  const linked = linkedDashboardPath(path)
  if (linked) {
    if (initial) return '/'
    // The default warm-link action can reuse a screen by file name, replacing its visit parameters.
    return followWarmDashboardLink(linked)?.then(() => null) ?? linked
  }
  if (Platform.OS === 'android') {
    const emailLink = /^(https:\/\/[^/?#]+)\/accept-invitation(?=[/?#]|$)/.exec(path)
    if (emailLink) {
      if (emailLink[1] !== process.env.EXPO_PUBLIC_API_BASE_URL?.replace(/\/$/, '')) return initial ? '/' : null
      const id = /^\/([^/?#]+)(?:\?[^#]*)?$/.exec(path.slice(emailLink[0].length))?.[1]
      return validInvitationId(id) ? nativeInvitationRoute(id) : '/invitation'
    }
  }
  const prefix = /^(?:blawby|krabiclaw):\/\/invitation(?=[/?#]|$)/.exec(path)
  if (prefix) {
    const query = /^\/?\?([^#]*)$/.exec(path.slice(prefix[0].length))
    const params = new URLSearchParams(query?.[1])
    const [id, repeated] = params.getAll('id')
    const delivery = params.get('delivery_ref')
    if (params.size === 1 && isTeamNotificationReference(delivery)) {
      return '/invitation?delivery_ref=' + delivery
    }
    if (repeated === undefined && validInvitationId(id)) return nativeInvitationRoute(id)
    return '/invitation'
  }
  if (!sessionReturns.some(address => path.startsWith(address))) return path
  return initial ? '/' : null
}
