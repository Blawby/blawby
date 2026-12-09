export const ZARAZ_ANALYTICS_PURPOSE_ID = 'kc_analytics'

// Zaraz owns this cookie: it holds the visitor's answer for every purpose. Its
// presence means the visitor has answered, so the notice runs only when absent.
export const ZARAZ_CONSENT_COOKIE_NAME = 'kc_analytics_consent'

export type GoogleConsentSignal = 'granted' | 'denied'
export type GoogleConsentModePayload = Record<'ad_storage' | 'ad_user_data' | 'ad_personalization' | 'analytics_storage', GoogleConsentSignal>

export function buildGoogleConsentPayload(granted: boolean): GoogleConsentModePayload {
  const state: GoogleConsentSignal = granted ? 'granted' : 'denied'
  return { ad_storage: state, ad_user_data: state, ad_personalization: state, analytics_storage: state }
}

/**
 * Initializes Cloudflare Zaraz's native Google Consent Mode v2 state before Zaraz processes events.
 * Zero-dependency helper so nuxt.config can inline it verbatim right after Zaraz's <head> stub.
 */
export function initZarazGoogleConsentMode(
  zaraz: { set?: (key: string, value: GoogleConsentModePayload) => void } | undefined,
  rawCookie: string,
  cookieName: string,
  purposeId: string,
): void {
  if (!zaraz?.set) return
  const payload = (granted: boolean): GoogleConsentModePayload => {
    const state: GoogleConsentSignal = granted ? 'granted' : 'denied'
    return { ad_storage: state, ad_user_data: state, ad_personalization: state, analytics_storage: state }
  }
  // Granted until the visitor rejects on the notice; their stored answer replaces it below.
  zaraz.set('google_consent_default', payload(true))
  const match = rawCookie.split('; ').find(part => part.startsWith(`${cookieName}=`))
  if (!match) return
  try {
    const parsed = JSON.parse(decodeURIComponent(match.slice(cookieName.length + 1))) as Record<string, unknown> | null
    if (parsed && typeof parsed === 'object') {
      zaraz.set('google_consent_update', payload(parsed[purposeId] === true))
    }
  } catch { /* unreadable consent cookie leaves the default state */ }
}

/**
 * An identifier is not consent: whenever the visitor's analytics choice is anything but "accepted" and billing is used signed in, the server
 * erases every GA identifier it stored for them. Run when the choice changes and when the signed-in dashboard opens, so a choice made while signed
 * out (accept, subscribe, sign out, reject, sign back in) is still honored.
 */
export async function reconcileAnalyticsConsent(): Promise<void> {
  const consent = (window as { zaraz?: { consent?: { APIReady?: boolean; getAll(): Record<string, boolean> } } }).zaraz?.consent
  if (!consent?.APIReady || consent.getAll()[ZARAZ_ANALYTICS_PURPOSE_ID] === true) return
  const response = await fetch('/api/billing/analytics-consent', { method: 'POST', credentials: 'same-origin' })
  if (!response.ok) throw new Error(`Analytics consent reconciliation was not applied (${response.status})`)
}
