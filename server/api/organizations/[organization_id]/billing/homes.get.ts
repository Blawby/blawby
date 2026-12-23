import { timeRequestPhase } from '~/server/utils/request-metrics'
import { defineHandler } from 'nitro'
import { getQuery, getRouterParam } from 'nitro/h3'
import { jsonResponse } from '~/server/utils/api-response'
import { homeActivationTerms, homesQuote, prepareHomesQuote, parseHomesAdding } from '~/server/utils/billing'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { applicationLocale } from '~/server/utils/localization'
import { platformText } from '~/shared/platform-locales'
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
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const amount = (cents: number) => new Intl.NumberFormat(locale, { style: 'currency', currency: quote.currency }).format(cents / 100)
  const date = (iso: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: organization.timezone }).format(new Date(iso))
  let detail: string
  if (!quote.adding.allowed) detail = t('your_plan_includes_live_homes_review_it_before_turning_on_these_listings', { count: quote.homes.included })
  else if (!quote.adding.amount_minor) detail = t('these_listings_add_no_charge_to_your_subscription')
  else {
    const { trial_end, period_end } = quote.billing
    const end = trial_end ?? period_end
    if (!end) throw new Error('A billed home has no billing period')
    detail = t(trial_end ? 'homes_charge_billing_starts_when_your_free_trial_ends' : 'homes_charge_billed_on_your_next_invoice_for_the_period_ending',
      { value_1: quote.adding.additional_homes, value_2: amount(quote.homes.additional_price_minor), value_3: amount(quote.adding.amount_minor), value_4: date(end) })
  }
  return jsonResponse({ ...quote, review: { title: t('turn_on_homes_question', { count: adding }), detail, cancel_label: t('cancel'),
    submit_label: quote.adding.allowed ? t('turn_on_homes', { count: adding }) : null, billing_label: quote.adding.allowed ? null : t('see_plan_and_billing'), terms: homeActivationTerms(quote) } })
})
