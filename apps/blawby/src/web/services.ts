import { PLATFORM_THEME_STORAGE_KEY, readPlatformThemePreference } from '../../../../shared/platform-theme'
import { CONVERSION_EVENT_CATALOG, type ConversionEventDefinition } from '../../../../utils/organization-conversion-events'

declare global {
  interface Window {
    /** Cloudflare Zaraz, injected at the edge; its GA4 tool mirrors `track` while the analytics purpose is granted. */
    zaraz?: {
      track(eventName: string, params?: Record<string, unknown>): void
      set(key: string, value: string | undefined, options?: { scope?: 'page' | 'session' | 'persist' }): void
      consent?: { APIReady?: boolean; getAll(): Record<string, boolean> }
    }
  }
}

// Analytics

type BrowserEvent = 'organization_created' | 'subscription_upgrade' | 'subscription_downgrade' | 'dashboard_visited'

/**
 * A signed-in product-usage event: recorded natively first, then mirrored to Google Analytics through Zaraz with the same id and allowlisted
 * properties. A dashboard page is never a tracked pageview, so the event has no page origin. Rejects when the native record refused it.
 */
export async function track(eventName: BrowserEvent, organizationId: string | undefined, properties: Record<string, string | number | boolean | undefined> = {}) {
  // A browser driven by automation says so itself; its visits are not visitors.
  if (navigator.webdriver === true) return
  const definition: ConversionEventDefinition = CONVERSION_EVENT_CATALOG[eventName]
  const kept = Object.fromEntries(Object.entries(properties).filter(([name]) => definition.properties?.includes(name)))
  const eventId = crypto.randomUUID()
  const response = await fetch('/api/analytics/interactions', {
    method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', keepalive: true,
    body: JSON.stringify({ event_id: eventId, occurred_at: new Date().toISOString(), event_name: eventName, organization_id: organizationId, page_event_id: null, properties: kept }),
  })
  if (!response.ok) throw new Error(`Native analytics collection was rejected (${response.status})`)
  window.zaraz?.track(eventName, { event_id: eventId, ...kept, ...organizationId ? { organization_id: organizationId } : {}, device_language: navigator.language, is_prod: process.env.NODE_ENV === 'production' })
}

export function setUserId(userId: string | null | undefined) {
  window.zaraz?.set('user_id', userId ?? undefined, { scope: 'session' })
}
export const trackOrganizationCreated = (organizationId: string) => track('organization_created', organizationId)
export const trackDashboardVisited = (section: string, organizationId?: string) => track('dashboard_visited', organizationId, { dashboard_section: section })


export type AppearancePreference = 'system' | 'light' | 'dark'
const systemScheme = () => window.matchMedia('(prefers-color-scheme: dark)')
const schemeListeners = new Set<(scheme: 'light' | 'dark') => void>()

/** The reader's appearance on this browser, kept where the rest of the site reads it. */
export const appearance = {
  read: (): AppearancePreference => readPlatformThemePreference(localStorage, PLATFORM_THEME_STORAGE_KEY) ?? 'system',
  write(value: AppearancePreference) {
    localStorage.setItem(PLATFORM_THEME_STORAGE_KEY, value)
    applyAppearance()
  },
}

/** The scheme the page draws in: the reader's choice, or the system's under `system`. */
export function colorScheme(): 'light' | 'dark' {
  const preference = appearance.read()
  return preference === 'system' ? systemScheme().matches ? 'dark' : 'light' : preference
}

function applyAppearance() {
  const scheme = colorScheme()
  document.documentElement.classList.toggle('dark', scheme === 'dark')
  // The page's colours follow the system unless the root says otherwise (shared/dashboard-web-css.ts): a reader who chose light on a dark system.
  document.documentElement.classList.toggle('light', appearance.read() === 'light')
  for (const listener of schemeListeners) listener(scheme)
}

/** Applies the appearance to the document now, and again when the reader changes it or the system scheme changes; `listener` hears each scheme. */
export function followAppearance(listener: (scheme: 'light' | 'dark') => void): () => void {
  const media = systemScheme()
  schemeListeners.add(listener)
  media.addEventListener('change', applyAppearance)
  applyAppearance()
  return () => {
    schemeListeners.delete(listener)
    media.removeEventListener('change', applyAppearance)
  }
}

// Suggested replies

/** Suggested replies are each person's choice for one workspace in this browser; on until turned off. */
export function suggestedReplies(userId: string | undefined, organizationId: string | null) {
  const key = `blawby.suggested-replies.${userId ?? 'signed-out'}.${organizationId}`
  return {
    read: () => {
      const stored = localStorage.getItem(key)
      return stored === null || stored === 'true'
    },
    write: (value: boolean) => localStorage.setItem(key, String(value)),
  }
}
