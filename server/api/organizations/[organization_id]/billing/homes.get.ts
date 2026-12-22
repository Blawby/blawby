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
  const date = (iso: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(iso))
  let detail: string
  if (!quote.adding.allowed) detail = t('basic_includes_value_1_live_value_2_choose_a_plan_to_turn_on_these_listings', { value_1: quote.homes.included, value_2: t(quote.homes.included === 1 ? 'home_4ea140' : 'homes_cd6688') })
  else if (!quote.adding.amount_minor) detail = t('these_listings_add_no_charge_to_your_subscription')
  else {
    const billed = quote.billing.trial_end ?? quote.billing.period_end
    if (!billed) throw new Error('A billed home has no billing period')
    detail = t(quote.billing.trial_end ? 'value_1_once_your_free_trial_ends_on_value_2_it_is' : 'value_1_billed_on_your_next_invoice_on_value_2', {
      value_1: t('value_1_homes_at_value_2_per_month_value_3_in_total', { value_1: quote.adding.additional_homes, value_2: amount(quote.homes.additional_price_minor), value_3: amount(quote.adding.amount_minor) }),
      value_2: date(billed),
    })
  }
  return jsonResponse({ ...quote, review: { title: t('turn_on_value_1_homes_question', { value_1: adding }), detail, cancel_label: t('cancel'),
    submit_label: quote.adding.allowed ? t('turn_on_value_1_homes', { value_1: adding }) : null, billing_label: quote.adding.allowed ? null : t('plan_and_billing'), terms: homeActivationTerms(quote) } })
})
