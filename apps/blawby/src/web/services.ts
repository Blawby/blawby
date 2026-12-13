import type { DashboardHost } from '@blawby/dashboard/host'
import type { CatalogItinerary } from '../../../../shared/catalog-screen'
import { isCurrencyCode } from '../../../../shared/currencies'
import { PLATFORM_THEME_STORAGE_KEY, readPlatformThemePreference } from '../../../../shared/platform-theme'
import { formatMinorAmount } from '../../../../shared/prices'
import { buildStripeSubscriptionMetadata, classifyStripePlanChange } from '../../../../shared/stripe-ga4'
import { ZARAZ_ANALYTICS_PURPOSE_ID } from '../../../../shared/zaraz-consent-mode'
import { isRecord } from '../../../../server/utils/type-guards'
import { parseGaClientId, parseGaSessionId } from '../../../../utils/ga-cookies'
import { CONVERSION_EVENT_CATALOG, type ConversionEventDefinition } from '../../../../utils/organization-conversion-events'
import { formatCalendarDate, formatTime, formatTimestamp } from '../../../../utils/timezone'
import { authClient } from '../auth.web'

/** The browser's own services of the dashboard: Stripe billing and Google Calendar through Better Auth, analytics through Zaraz, appearance, and printing. */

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

type BrowserEvent = 'organization_created' | 'subscription_upgrade' | 'subscription_downgrade' | 'subscription_checkout_success' | 'dashboard_visited'

/**
 * A signed-in product-usage event: recorded natively first, then mirrored to Google Analytics through Zaraz with the same id and allowlisted
 * properties. A dashboard page is never a tracked pageview, so the event has no page origin. Rejects when the native record refused it.
 */
async function track(eventName: BrowserEvent, organizationId: string | undefined, properties: Record<string, string | number | boolean | undefined> = {}) {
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
export const trackSubscriptionCheckoutSuccess = (organizationId: string, plan?: string) => track('subscription_checkout_success', organizationId, { plan })
export const trackDashboardVisited = (section: string, organizationId?: string) => track('dashboard_visited', organizationId, { dashboard_section: section })

/** The GA identifiers a checkout carries to Stripe, read only while the visitor has accepted analytics. */
function billingAnalyticsContext(): { gaClientId?: string; gaSessionId?: string; gaSessionCapturedAt?: number } {
  if (window.zaraz?.consent?.getAll()[ZARAZ_ANALYTICS_PURPOSE_ID] !== true) return {}
  const gaClientId = parseGaClientId(document.cookie)
  const gaSessionId = parseGaSessionId(document.cookie)
  return { ...gaClientId ? { gaClientId } : {}, ...gaSessionId ? { gaSessionId: String(gaSessionId), gaSessionCapturedAt: Math.floor(Date.now() / 1000) } : {} }
}

// Billing

/**
 * Changes the business's plan through Better Auth Stripe: the change must be one `/api/billing/status` still offers, the intent is recorded for
 * the GA4 purchase Stripe reports later, and the browser goes to Stripe's page. Stripe returns to the billing screen, or to `service` on it.
 */
export async function startOrganizationCheckout(request: DashboardHost['request'], organization: { id: string; slug: string }, plan: string, service?: 'managed-ads' | 'strategy') {
  const scope = new URLSearchParams({ org: organization.slug })
  const status = await request(`/api/billing/status?${new URLSearchParams({ organization_id: organization.id, org: organization.slug })}`)
  const billing = isRecord(status) && status.success === true && isRecord(status.billing) ? status.billing : null
  const changes = billing && isRecord(billing.actions) && Array.isArray(billing.actions.changes) ? billing.actions.changes : null
  if (!billing || typeof billing.plan !== 'string' || typeof billing.can_update !== 'boolean' || !changes?.every(change => isRecord(change) && typeof change.plan === 'string')) {
    throw new Error('Invalid response from /api/billing/status: API response did not match its contract')
  }
  if (!billing.can_update || !changes.some(change => change.plan === plan)) throw new Error('This plan change is no longer available. Review Plan and billing before approving another change.')
  const subscriptionId = typeof billing.stripeSubscriptionId === 'string' ? billing.stripeSubscriptionId : undefined
  const action = classifyStripePlanChange(billing.plan, plan, Boolean(subscriptionId))
  if (!action) throw new Error('The selected plan is already active')

  // The upgrade or downgrade interaction and the intent are this change's writes: either refused, the change does not start.
  const context = billingAnalyticsContext()
  const [, intent] = await Promise.all([
    action === 'upgrade' ? track('subscription_upgrade', organization.id, { plan }) : action === 'downgrade' ? track('subscription_downgrade', organization.id, { plan }) : undefined,
    request(`/api/billing/analytics-intent?${scope}`, 'POST', {
      organizationId: organization.id, subscriptionId: subscriptionId ?? null, action,
      gaClientId: context.gaClientId ?? null, gaSessionId: context.gaSessionId ?? null, gaSessionCapturedAt: context.gaSessionCapturedAt ?? null,
      previousPriceId: null, newPriceId: null, effectiveTiming: action === 'downgrade' ? 'period_end' : 'immediate', source: 'browser',
    }),
  ])
  if (!isRecord(intent) || intent.success !== true || typeof intent.intent_id !== 'string') throw new Error('Invalid response from /api/billing/analytics-intent: API response did not match its contract')

  const session = await authClient.getSession()
  if (session.error) throw new Error(session.error.message || 'Your session could not be read.')
  const back = new URL(`/dashboard/${encodeURIComponent(organization.slug)}/billing${service ? `/${service}` : ''}`, window.location.origin)
  const success = new URL(back)
  success.searchParams.set('success', 'true')
  success.searchParams.set('plan', plan)
  const cancel = new URL(back)
  cancel.searchParams.set('canceled', 'true')
  const { url } = await authClient.subscription.upgrade({
    plan, referenceId: organization.id, ...subscriptionId ? { subscriptionId } : {}, customerType: 'organization',
    metadata: { organization_id: organization.id, ...buildStripeSubscriptionMetadata(action, context, session.data?.user.id) },
    ...action === 'downgrade' && { scheduleAtPeriodEnd: true },
    successUrl: success.href, cancelUrl: cancel.href, returnUrl: back.href, disableRedirect: true,
  }, { throw: true })
  if (!url) throw new Error('Missing checkout URL from Better Auth Stripe')
  window.location.assign(url)
}

/** Stripe's hosted portal for the business: card, invoices, receipts, cancelling. It returns to this page without the checkout's outcome. */
export async function openBillingPortal(organizationId: string) {
  const back = new URL(window.location.href)
  for (const key of ['success', 'canceled', 'plan']) back.searchParams.delete(key)
  const { url } = await authClient.subscription.billingPortal({ referenceId: organizationId, customerType: 'organization', returnUrl: back.href, disableRedirect: true }, { throw: true })
  if (!url) throw new Error('Missing billing portal URL')
  window.location.assign(url)
}

// Appearance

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

// Itinerary

const ITINERARY_STYLE = `
*{box-sizing:border-box;margin:0;padding:0}
@page{size:auto;margin:16mm}
body{background:white;color:#181818;font:11pt/1.5 system-ui,sans-serif;overflow-wrap:anywhere}
header,dl{padding-bottom:12pt;border-bottom:1px solid #d0d0d0;margin-bottom:16pt}
h1{font-size:23pt;font-weight:700}
h2{font-size:15pt;font-weight:650}
h3{font-size:inherit;font-weight:650;break-after:avoid}
img{display:block;width:auto;max-width:100%;max-height:43mm;margin-bottom:10pt;object-fit:contain}
dl{margin-top:12pt}
dl div{display:grid;grid-template-columns:36% 1fr;gap:8pt;padding-block:3pt;break-inside:avoid}
dt{font-weight:600}
section+section{margin-top:10pt}
ul{list-style:disc;padding-inline-start:18pt}
.manual{white-space:pre-wrap}`

/**
 * Prints a reservation's itinerary, for a visa application, in `locale` with that locale's platform catalog (`messages`), naming up to the party's
 * size of `guestNames`. The paper is its own document in a hidden frame, printed once its cover photo and fonts are ready.
 */
export async function printItinerary(itinerary: CatalogItinerary, messages: Readonly<Record<string, string>>, locale: string, guestNames: readonly string[] = []) {
  const text = (key: string, values: Record<string, string | number> = {}) => {
    if (!Object.hasOwn(messages, key)) throw new Error(`Platform locale ${locale} is missing ${key}`)
    return messages[key]!.replace(/\{(\w+)\}/g, (placeholder, name: string) => name in values ? String(values[name]) : placeholder)
  }
  const names = guestNames.map(name => name.trim()).filter(Boolean)
  if (names.length > itinerary.party_size) throw new Error(text('cms.enter_up_to_value_1_names_for_this_reservation', { value_1: itinerary.party_size }))
  if (names.some(name => name.length > 160)) throw new Error(text('cms.each_name_must_be_160_characters_or_fewer'))

  const { schedule } = itinerary
  const day = (date: string, time: string | null) => {
    const value = formatCalendarDate(date, locale, { dateStyle: 'long' })
    return time ? `${value} · ${formatTime(time, locale)}` : value
  }
  const moment = (instant: string, timeZone: string) => formatTimestamp(instant, locale, timeZone, { dateStyle: 'long', timeStyle: 'short' })
  const money = ({ amount, currency }: { amount: number; currency: string }) => {
    if (!Number.isSafeInteger(amount) || !isCurrencyCode(currency)) throw new Error('Invalid currency-safe payment amount')
    return `${amount < 0 ? '-' : ''}${formatMinorAmount(Math.abs(amount), currency, locale)}`
  }
  const facts: Array<readonly [label: string, value: string]> = [
    [text('cms.confirmation_code'), itinerary.confirmation_code],
    ...schedule.unit === 'nights'
      ? [[text('cms.check_in'), day(schedule.check_in_date, schedule.check_in_time)], [text('cms.checkout'), day(schedule.check_out_date, schedule.check_out_time)]] as const
      : [[text('cms.starts'), moment(schedule.starts_at, schedule.timezone)], [text('cms.ends'), moment(schedule.ends_at, schedule.timezone)]] as const,
    [text('cms.guests'), new Intl.NumberFormat(locale).format(itinerary.party_size)],
    ...names.length ? [[text('cms_metadata.itinerary.guest_names'), names.join(', ')] as const] : [],
    ...itinerary.host_name ? [[text('cms_metadata.itinerary.hosted_by'), itinerary.host_name] as const] : [],
    ...itinerary.paid.length ? [[text('cms.amount_paid'), itinerary.paid.map(money).join(' · ')] as const] : [],
  ]
  const heading = text('cms.travel_itinerary')
  const manual = itinerary.house_manual ? text('cms.house_manual') : null
  const rules = itinerary.house_rules?.length ? text('cms.house_rules') : null

  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'
  document.body.append(frame)
  try {
    const paper = frame.contentDocument!
    const add = <Tag extends keyof HTMLElementTagNameMap>(parent: Node, tag: Tag, content?: string) => {
      const element = paper.createElement(tag)
      if (content !== undefined) element.textContent = content
      parent.appendChild(element)
      return element
    }
    paper.documentElement.lang = locale
    add(paper.head, 'title', heading)
    add(paper.head, 'style', ITINERARY_STYLE)
    const article = add(paper.body, 'article')
    const header = add(article, 'header')
    add(header, 'h1', heading)
    add(header, 'p', itinerary.organization_name)
    const cover = itinerary.photo_url ? Object.assign(add(article, 'img'), { src: itinerary.photo_url, alt: itinerary.title }) : null
    add(article, 'h2', itinerary.title)
    if (itinerary.address) add(article, 'p', itinerary.address)
    const list = add(article, 'dl')
    for (const [label, value] of facts) {
      const row = add(list, 'div')
      add(row, 'dt', label)
      add(row, 'dd', value)
    }
    if (manual) {
      const section = add(article, 'section')
      add(section, 'h3', manual)
      add(section, 'p', itinerary.house_manual!).className = 'manual'
    }
    if (rules) {
      const section = add(article, 'section')
      add(section, 'h3', rules)
      const items = add(section, 'ul')
      for (const rule of itinerary.house_rules!) add(items, 'li', rule)
    }
    await cover?.decode()
    await paper.fonts.ready
    frame.contentWindow!.addEventListener('afterprint', () => frame.remove(), { once: true })
    frame.contentWindow!.print()
  } catch (error) {
    frame.remove()
    throw error
  }
}
