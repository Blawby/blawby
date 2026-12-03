import { parseCookie } from 'cookie-es'
import { ZARAZ_ANALYTICS_PURPOSE_ID, ZARAZ_CONSENT_COOKIE_NAME } from '../shared/zaraz-consent-mode'

export { ZARAZ_ANALYTICS_PURPOSE_ID, ZARAZ_CONSENT_COOKIE_NAME }

// GA4 tools run in Cloudflare Zaraz under Google Consent Mode v2 (cookieless
// pings when denied; full cookies only when accepted). Server-side Measurement
// Protocol and _ga identifiers stay gated on `readAnalyticsConsent === 'accepted'`.
/**
 * The event name the collector sends to Zaraz once the native pageview is accepted. The GA4
 * pageview action fires on a trigger that matches exactly this event and on nothing else, so Google
 * Analytics never records a page view the native record did not accept.
 */
export const NATIVE_PAGEVIEW_ZARAZ_EVENT = 'blawby_native_pageview'

/**
 * The visitor's own answer to the analytics purpose, from their Zaraz consent cookie. `absent`
 * means they have not answered (or the cookie is unreadable): that is not consent.
 */
export function readAnalyticsConsent(cookieHeader: string): 'accepted' | 'rejected' | 'absent' {
  const raw = parseCookie(cookieHeader)[ZARAZ_CONSENT_COOKIE_NAME]
  if (!raw) return 'absent'
  let purposes: unknown
  try { purposes = JSON.parse(raw) } catch { return 'absent' }
  if (typeof purposes !== 'object' || purposes === null) return 'absent'
  return (purposes as Record<string, unknown>)[ZARAZ_ANALYTICS_PURPOSE_ID] === true ? 'accepted' : 'rejected'
}
