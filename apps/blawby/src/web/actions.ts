import type { DashboardHost } from '@blawby/dashboard/host'
import type { CatalogItinerary } from '../../../../shared/catalog-screen'
import { isCurrencyCode } from '../../../../shared/currencies'
import { formatMinorAmount } from '../../../../shared/prices'
import { buildStripeSubscriptionMetadata, checkoutPaid, classifyStripePlanChange } from '../../../../shared/stripe-ga4'
import { ZARAZ_ANALYTICS_PURPOSE_ID } from '../../../../shared/zaraz-consent-mode'
import { isRecord } from '../../../../server/utils/type-guards'
import { parseGaClientId, parseGaSessionId } from '../../../../utils/ga-cookies'
import { formatCalendarDate, formatTime, formatTimestamp } from '../../../../utils/timezone'
import { authClient } from '../auth.web'
import { track } from './services'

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
 * the GA4 purchase Stripe reports later, and the browser goes to Stripe's page. Stripe returns to the billing screen, or, bought on the way to something
 * else, to `returnTo`, and to this page where it is left unpaid.
 */
export async function startOrganizationCheckout(request: DashboardHost['request'], organization: { id: string; slug: string }, plan: string, returnTo?: string) {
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
  const back = new URL(returnTo ?? `/dashboard/${encodeURIComponent(organization.slug)}/billing`, window.location.origin)
  const success = new URL(checkoutPaid(back.pathname + back.search, plan), back.origin)
  const cancel = new URL(returnTo ? window.location.href : back)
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
    ...itinerary.refunded?.length ? [[text('cms.refunded'), itinerary.refunded.map(money).join(' · ')] as const] : [],
    ...itinerary.net?.length ? [[text('cms.net_after_refunds'), itinerary.net.map(money).join(' · ')] as const] : [],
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
