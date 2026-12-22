import { timeRequestPhase } from '~/server/utils/request-metrics'
import { defineHandler } from 'nitro'
import { getQuery, getRouterParam } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { homeActivationTerms, homesQuote, prepareHomesQuote, parseHomesAdding } from '~/server/utils/billing'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, assertOrganizationWideAccess, memberAccessPrincipal } from '~/server/utils/member-access'

// What adding homes costs on this organization's plan, before they are added:
// the dashboard's home pages and the iOS import review ask here, and the
// answer is the same rule the write then applies.
export default defineHandler(async (event) => {
  const organizationId = getRouterParam(event, 'organization_id')
  if (!organizationId) return jsonResponse({ error: 'Organization ID is required' }, { status: 400 })
  const adding = parseHomesAdding(getQuery(event).adding)
  const plan = prepareHomesQuote({ sql: BATCH_VIEWER.organization })
  const { env, db, organization, rows } = await readDashboardMemberResources(event, organizationId, plan.queries)
  await assertOrganizationWideAccess(db, memberAccessPrincipal(organization, { env, event }))
  const quote = await timeRequestPhase(event, 'stripe_quote', () => homesQuote(env, db, organizationId, adding, rows))
  if (getQuery(event).view !== 'activation') return jsonResponse(quote)
  const homes = adding === 1 ? 'home' : 'homes'
  const amount = (cents: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: quote.currency }).format(cents / 100)
  const date = (iso: string) => new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: organization.timezone }).format(new Date(iso))
  let detail: string
  if (!quote.adding.allowed) detail = `Your plan includes ${quote.homes.included} live ${quote.homes.included === 1 ? 'home' : 'homes'}. Review your plan before turning on these listings.`
  else if (!quote.adding.amount_minor) detail = 'These listings add no charge to your current subscription.'
  else {
    if (!quote.billing.trial_end && !quote.billing.period_end) throw new Error('A billed home has no billing period')
    detail = `${quote.adding.additional_homes} × ${amount(quote.homes.additional_price_minor)} per month, ${amount(quote.adding.amount_minor)} in total. `
      + (quote.billing.trial_end ? `Billing starts when your free trial ends on ${date(quote.billing.trial_end)}.` : `Billed on your next invoice for the period ending ${date(quote.billing.period_end!)}.`)
  }
  return jsonResponse({ ...quote, review: { title: `Turn on ${adding} ${homes}?`, detail, cancel_label: 'Cancel',
    submit_label: quote.adding.allowed ? `Turn on ${adding} ${homes}` : null, billing_label: quote.adding.allowed ? null : 'See plan and billing', terms: homeActivationTerms(quote) } })
})
