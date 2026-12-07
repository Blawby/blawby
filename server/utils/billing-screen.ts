import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { getDashboardContext } from '~/server/utils/dashboard-context'
import { readDashboardWorkspaceAccess } from '~/server/utils/dashboard-context-service'
import { applicationLocale } from '~/server/utils/localization'
import { readOrganizationBillingScreen, readOrganizationServices } from '~/server/utils/billing-read'
import { cardBrandLabel, type Services } from '~/composables/usePaymentsSettings'
import { billingScreenEndpoint, type BillingLeaf, type CatalogRow, type CatalogScreenDocument, type CatalogScreenAction } from '~/shared/catalog-screen'
import { BUSINESS_ADDITIONS, BUSINESS_PLAN_ID, GROWTH_PLAN_ID, PAID_PLAN_PRICES, SERVICE_PRICES, STARTER_PLAN_ID, formatPlanPrice, formatPlanRecurring, isNewSalePlan, services as servicesRegistry, type billingServiceScreen } from '~/shared/billing-model'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { offer, offers } from '~/shared/offers'
import { platformText } from '~/shared/platform-locales'
import { classifyStripePlanChange } from '~/shared/stripe-ga4'
import { formatTimestamp } from '~/utils/timezone'

export const BILLING_LEAVES: readonly BillingLeaf[] = ['index', 'upgrade', 'change', 'strategy', 'managed-ads']

interface ServicesScreen { services: Services; can_update: boolean; screen: ReturnType<typeof billingServiceScreen> }

const TRIAL_WITHOUT_CARD = {
  cancel: 'cms.add_a_card_to_stay_on_value_1_without_one_the_plan_ends_with_the_trial',
  pause: 'cms.add_a_card_to_stay_on_value_1_without_one_the_plan_pauses_when_the_trial_ends',
  create_invoice: 'cms.add_a_card_to_pay_for_value_1_when_the_trial_ends',
} as const
const ADDITIONS: Record<string, [string, string | null]> = {
  'payments': ['cms.online_payments_and_direct_stay_booking', null],
  'google-ads': ['cms.google_ads_campaigns', 'cms.list_and_inspect_campaigns_create_search_campaigns_and_update_status_or_budgets'],
  'calendar-sync': ['cms.google_calendar_sync', 'cms.busy_on_your_calendar_booked_out_on_your_website_new_bookings_show_up_on_your_calendar'],
  'airbnb-sync': ['cms.airbnb_sync', 'cms.reservations_nightly_rates_and_open_dates_stay_in_step_with_airbnb'],
}
const REQUIREMENTS: Record<string, string> = {
  google_ads_usd: 'cms.google_ads_connected_and_billed_in_usd', business_plan: 'cms.business_subscription_with_managed_ads_billing',
  default_payment_method: 'cms.default_billing_payment_method', paid_plan: 'cms.active_paid_subscription',
}
const NEXT: Record<string, [string, string]> = {
  connect_google_ads: ['cms.connect_google_ads', 'cms.choose_the_google_ads_account_you_want_chris_to_manage_managed_ads_uses_accounts_billed'],
  review_plan: ['cms.review_business_plan', 'cms.business_includes_the_billing_support_for_managed_ads'],
  payment_method: ['cms.add_payment_method', 'cms.save_a_default_payment_method_for_your_plan_in_stripe'],
}

/** Plan and billing: the subscription Better Auth Stripe keeps, read through the endpoints that already answer it, in one document per screen. */
export async function readBillingScreen(event: H3Event, slug: string, leaf: BillingLeaf): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, key, values)
  const { screen: { billing, plans, homes, services, payment_methods: methods, owner_name: owner } } = await readOrganizationBillingScreen(event, { slug })
  const canUpdate = billing.can_update
  // Apple lets the iPhone app link to a purchase outside the App Store only on the United States storefront (App Review Guidelines 3.1.1(a), 3.1.3); the app names its storefront on each request.
  const storefront = event.req.headers.get('x-blawby-storefront')
  const purchasable = canUpdate && (storefront === null || storefront === 'USA')
  const storeNote = canUpdate && !purchasable ? [{ id: 'storefront', group: 'notice', label: t('cms.external_plan_purchases_aren_t_available_in_this_app_store_session') }] : []
  const base = `/dashboard/${encodeURIComponent(slug)}/billing`
  const link = (path: string, params: Record<string, string> = {}) => {
    const search = new URLSearchParams(params)
    const to = `${base}${path ? `/${path}` : ''}${search.size ? `?${search}` : ''}`
    return { to, document: { kind: 'catalog_screen' as const, endpoint: billingScreenEndpoint(slug, (path || 'index') as BillingLeaf, params) } }
  }
  const nameOf = (id: string) => plans.find(plan => plan.id === id)?.name ?? id
  const date = (value: string) => formatTimestamp(value, locale, 'UTC', { dateStyle: 'medium' })
  const monthly = (cents: number) => formatPlanRecurring(cents, 'USD')
  const checkout = (plan: string, label: string, service?: 'managed-ads' | 'strategy'): CatalogScreenAction => ({ kind: 'start_checkout', label, plan, ...(service ? { service } : {}) })
  const onStarter = billing.plan === STARTER_PLAN_ID && !billing.stripeSubscriptionId
  const owners = !canUpdate ? [{ id: 'owner', group: 'notice', label: [t('cms.only_the_organization_owner_can_manage_billing'), owner ? t('cms.contact_value_1_to_change_or_cancel_your_plan', { value_1: owner }) : ''].filter(Boolean).join(' ') }] : []
  // What Business adds, each led by its offer's picture.
  const additionRows = (group: string): CatalogRow[] => BUSINESS_ADDITIONS.map(row => ({ id: row.id, group, label: t(ADDITIONS[row.id]![0]), summary: ADDITIONS[row.id]![1] ? t(ADDITIONS[row.id]![1]!) : row.summary,
    image: offers(locale).find(item => item.id === row.id.replace('-', '_'))?.illustration, image_fit: 'contain' as const }))
  const stripeNote = t('cms.stripe_shows_the_total_before_you_pay')

  if (leaf === 'change') {
    if (!billing.actions.changes.some(change => change.plan === GROWTH_PLAN_ID && change.timing === 'period_end')) throw new HTTPError({ statusCode: 404, message: t('cms.there_is_no_plan_change_for_this_plan') })
    return { title: t('cms.change_plan'), presentation: dashboardPresentation, fields: [],
      lead: billing.periodEnd ? t('cms.value_1_continues_until_value_2_then_value_3_at_value_4_without_what_is_listed_here', { value_1: nameOf(BUSINESS_PLAN_ID), value_2: date(billing.periodEnd), value_3: nameOf(GROWTH_PLAN_ID), value_4: monthly(PAID_PLAN_PRICES[GROWTH_PLAN_ID].monthly) }) : undefined,
      groups: [{ id: 'plan', label: nameOf(GROWTH_PLAN_ID) }, { id: 'additions', label: t('cms.business_plan_name') }],
      rows: [{ id: 'growth', group: 'plan', label: nameOf(GROWTH_PLAN_ID), value: monthly(PAID_PLAN_PRICES[GROWTH_PLAN_ID].monthly) }, ...additionRows('additions'),
        ...storeNote, ...(purchasable ? [{ id: 'change', group: 'plan', label: t('cms.change_to_value_1', { value_1: nameOf(GROWTH_PLAN_ID) }), action: checkout(GROWTH_PLAN_ID, t('cms.change_to_value_1', { value_1: nameOf(GROWTH_PLAN_ID) })) }] : [{ id: 'owners', group: 'notice', label: t('cms.owners_change_the_plan') }])] }
  }

  if (leaf === 'upgrade') {
    const query = getQuery(event)
    const service = query.service === 'managed-ads' || query.service === 'strategy' ? query.service : undefined
    if (!billing.actions.changes.some(change => change.timing === 'immediate')) throw new HTTPError({ statusCode: 404, message: t('cms.there_is_no_upgrade_for_this_plan') })
    const notice = canUpdate ? storeNote : [{ id: 'owners', group: 'notice', label: t('cms.owners_change_the_plan') }]
    if (onStarter && service !== 'managed-ads') {
      const features = (id: string) => id === GROWTH_PLAN_ID ? [offer('custom_domain', locale).name, t('cms.social_publishing'), t('cms.whatsapp_booking_alerts')]
        : [t('cms.everything_in_value_1', { value_1: nameOf(GROWTH_PLAN_ID) }), ...BUSINESS_ADDITIONS.map(row => row.id === 'payments' ? t('cms.payments_and_direct_stays') : t(ADDITIONS[row.id]![0]))]
      const plans = [GROWTH_PLAN_ID, BUSINESS_PLAN_ID]
      return { title: t('cms.choose_a_plan'), lead: stripeNote, presentation: dashboardPresentation, ...(service ? { back_to: `${base}/${service}` } : {}),
        fields: [{ key: 'plan', label: t('cms.plans'), kind: 'radio', value: query.plan === BUSINESS_PLAN_ID ? BUSINESS_PLAN_ID : GROWTH_PLAN_ID, disabled: !purchasable,
          choices: plans.map(id => ({ value: id, label: nameOf(id), description: [monthly(PAID_PLAN_PRICES[id].monthly), ...features(id)].join(' · ') })) }],
        rows: notice, ...(purchasable ? { save_label: t('cms.continue_to_stripe'), commit: { kind: 'start_checkout' as const, ...(service ? { service } : {}) } } : {}) }
    }
    return { title: t('cms.upgrade_to_business'), presentation: dashboardPresentation, fields: [], ...(service ? { back_to: `${base}/${service}` } : {}),
      groups: [{ id: 'plan', label: nameOf(BUSINESS_PLAN_ID) }, { id: 'additions', label: t('cms.business_plan_name') }],
      rows: [...notice, { id: 'business', group: 'plan', label: nameOf(BUSINESS_PLAN_ID), value: monthly(PAID_PLAN_PRICES[BUSINESS_PLAN_ID].monthly) }, ...additionRows('additions'),
        { id: 'note', group: 'additions', label: onStarter ? stripeNote : t('cms.this_upgrade_applies_immediately_stripe_calculates_any_prorated_charge_for_the_rest') },
        ...(purchasable ? [{ id: 'upgrade', group: 'plan', label: t('cms.agree_and_upgrade_to_business'), action: checkout(BUSINESS_PLAN_ID, t('cms.agree_and_upgrade_to_business'), service) }] : [])] }
  }

  if (leaf === 'strategy' || leaf === 'managed-ads') {
    const key = leaf === 'strategy' ? 'strategy' : 'managed_ads'
    const state = await readOrganizationServices(event, slug, key, true) as ServicesScreen
    const registry = servicesRegistry(locale)[key]
    const shown = offer(key, locale)
    const on = Boolean(state.services[key])
    const next = state.screen.next_action
    const strategy = state.services.strategy
    const price = leaf === 'strategy'
      ? strategy ? formatPlanRecurring(strategy.amount, strategy.currency) : t('cms.value_1_per_month_added_to_your_plan_and_billed_with_it', { value_1: formatPlanPrice(SERVICE_PRICES.strategy.monthly) })
      : t('cms.value_1_added_to_your_plan_s_invoice', { value_1: `${registry.price[0]!.toUpperCase()}${registry.price.slice(1)}` })
    const since = leaf === 'strategy' ? state.services.strategy?.since : state.services.managed_ads?.agreed_at
    const toggle: CatalogScreenAction = { kind: 'request', label: on ? t('cms.turn_off') : t('cms.agree_and_turn_on'),
      requests: [{ path: `/api/dashboard/services?${new URLSearchParams({ org: slug })}`, method: 'POST', body: { service: key, action: on ? 'end' : 'agree', ...(leaf === 'strategy' ? { attempt: crypto.randomUUID() } : {}) } }] }
    return { title: registry.name, presentation: dashboardPresentation, fields: [],
      groups: [{ id: 'about', label: registry.name }, { id: 'requirements', label: t('cms.service_requirements') }, { id: 'state', label: t('cms.on') }],
      rows: [
        { id: 'offer', group: 'about', label: shown.headline, summary: shown.line, image: shown.illustration, image_fit: 'contain', value: price },
        ...(!state.can_update ? [{ id: 'owners', group: 'about', label: t('cms.owners_turn_services_on_and_off') }] : []),
        ...state.screen.requirements.map(row => ({ id: row.id, group: 'requirements', label: REQUIREMENTS[row.id] ? t(REQUIREMENTS[row.id]!) : row.label, status: row.met ? 'success' as const : 'neutral' as const })),
        ...(on && since ? [{ id: 'since', group: 'state', label: t('cms.on_since_value_1', { value_1: date(since) }), summary: registry.ending }] : []),
        ...(!on && state.can_update && next ? [{ id: next.id, group: 'state', label: NEXT[next.id] ? t(NEXT[next.id]![0]) : next.label, summary: NEXT[next.id] ? t(NEXT[next.id]![1]) : next.detail,
          ...(next.to ? { to: next.to } : { action: { kind: 'open_stripe_billing_portal' as const, label: NEXT[next.id] ? t(NEXT[next.id]![0]) : next.label } }) }] : []),
        ...(!on && state.can_update && !next && state.screen.can_agree ? [{ id: 'consent', group: 'state', label: registry.consent }] : []),
        ...(state.screen.can_end || state.screen.can_agree ? [{ id: 'toggle', group: 'state', label: toggle.label, action: toggle }] : []),
      ] }
  }

  // The plan and what it bills: the card, the next date and what happens to a trial without one.
  const params = Object.fromEntries(['success', 'plan', 'canceled', 'checkout'].flatMap(name => { const value = getQuery(event)[name]; return typeof value === 'string' ? [[name, value]] : [] }))
  const subscription = billing.subscription_price
  const scheduled = billing.scheduled_plan ?? null
  const main = methods.find(entry => entry.default) ?? methods[0]
  const card = main ? `${cardBrandLabel(main.brand)} •••• ${main.last4}` : null
  const planName = subscription?.name ?? nameOf(billing.plan)
  const price = subscription ? formatPlanRecurring(subscription.amount, subscription.currency) : t('cms.free_price')
  const changesTo = scheduled ? t('cms.changes_to_value_1_on_value_2', { value_1: nameOf(scheduled.plan), value_2: date(scheduled.at) }) : null
  const parts: string[] = []
  if (!onStarter) {
    const trial = subscription?.trial
    if (trial) {
      parts.push(t('cms.free_trial_ends_value_1', { value_1: date(trial.end) }))
      if (billing.cancelAtPeriodEnd) parts.push(t('cms.value_1_ends_with_the_trial', { value_1: planName }))
      else if (changesTo) parts.push(changesTo)
      else if (!card) parts.push(t(TRIAL_WITHOUT_CARD[trial.missing_payment_method as keyof typeof TRIAL_WITHOUT_CARD], { value_1: planName }))
    } else if (billing.status === 'past_due') parts.push(t('cms.payment_past_due'))
    else if (changesTo) parts.push(changesTo)
    else if (billing.periodEnd) parts.push(t(billing.cancelAtPeriodEnd ? 'cms.ends_value_1' : 'cms.renews_value_1', { value_1: date(billing.periodEnd) }))
    if (card) parts.push(card)
  }
  const change = billing.actions.label ? (() => { const downgrade = billing.actions.changes.some(entry => entry.timing === 'period_end'); return { label: billing.actions.label!, ...link(downgrade ? 'change' : 'upgrade'), outline: downgrade } })() : null
  const registry = servicesRegistry(locale)
  const serviceCards = (['managed_ads', 'strategy'] as const).map((key): CatalogRow => {
    const shown = offer(key, locale)
    const id = key === 'managed_ads' ? 'managed-ads' : 'strategy'
    return { id, group: 'services', label: shown.headline, summary: shown.line, eyebrow: shown.name, image: shown.illustration, image_fit: 'contain', card_style: 'banner',
      value: key === 'managed_ads' ? registry.managed_ads.price : services.strategy ? formatPlanRecurring(services.strategy.amount, services.strategy.currency) : monthly(SERVICE_PRICES.strategy.monthly),
      ...(services[key] ? { badge: { label: t('cms.on'), tone: 'success' as const } } : {}), ...link(id) }
  })
  const { features } = await readDashboardWorkspaceAccess(event, await getDashboardContext(event, { organizationSlug: slug }))
  const homesRow = homes && features.includes('stays') ? (() => {
    const counted = `${t('cms.value_1_live', { value_1: homes.homes.used })} · ${t(homes.homes.drafts === 1 ? 'cms.value_1_draft' : 'cms.value_1_drafts', { value_1: homes.homes.drafts })}`
    const summary = homes.homes.limit !== null ? `${counted} · ${t('cms.this_plan_includes_value_1', { value_1: homes.homes.limit })}`
      : homes.homes.additional_price_minor ? `${counted} · ${t('cms.value_1_per_month', { value_1: formatPlanPrice(homes.homes.amount_minor) })}${homes.billing.trial_end ? ` ${t('cms.after_your_free_trial')}` : ''}`
        : `${counted} · ${t('cms.not_billed_on_this_subscription')}`
    return [{ id: 'homes', group: 'billing', label: t('cms.homes'), summary }]
  })() : []
  const returned = params.success === 'true' ? [{ id: 'returned', group: 'notice', status: 'success' as const,
    label: params.plan && billing.plan === params.plan ? t('cms.payment_confirmed_your_plan_has_been_updated') : t('cms.payment_is_processing_your_plan_will_activate_after_stripe_confirms_the_subscription') }]
    : params.canceled === 'true' ? [{ id: 'returned', group: 'notice', status: 'error' as const, label: t('cms.payment_was_canceled_your_plan_was_not_changed') }] : []
  // A plan chosen on the pricing page starts only a way up, and only for someone who changes billing.
  const chosen = params.checkout
  const step = chosen && !billing.cancelAtPeriodEnd && !billing.scheduled_plan ? classifyStripePlanChange(billing.plan, chosen, Boolean(billing.stripeSubscriptionId)) : null
  const auto = chosen && isNewSalePlan(chosen) && (step === 'upgrade' || step === 'initial_subscription') && purchasable ? checkout(chosen, t('cms.continue_to_stripe')) : undefined
  return { title: t('cms.plan_and_billing'), presentation: dashboardPresentation, fields: [], ...(auto ? { auto_action: auto } : {}),
    auto_open: canUpdate && !params.checkout ? change && !change.outline ? change.to : `${base}/managed-ads` : undefined,
    groups: [{ id: 'notice', label: '' }, { id: 'plan', label: t('cms.current_plan') }, { id: 'services', label: '' }, { id: 'billing', label: '' }],
    rows: [...owners, ...returned,
      { id: 'plan', group: 'plan', label: planName, eyebrow: t('cms.current_plan'), value: price, lines: parts.length ? [parts.join(' · ')] : undefined, image: '/images/website/storefront.webp', image_fit: 'contain' },
      ...(canUpdate && change ? [{ id: 'change', group: 'plan', label: change.label, to: change.to, document: change.document }]
        : canUpdate && billing.actions.restore ? [{ id: 'keep', group: 'plan', label: t('cms.keep_value_1', { value_1: planName }), action: { kind: 'restore_subscription' as const, label: t('cms.keep_value_1', { value_1: planName }) } }] : []),
      ...serviceCards, ...homesRow,
      ...(canUpdate && billing.stripeCustomerId ? [{ id: 'portal', group: 'billing', label: t('cms.manage_billing'), summary: t('cms.card_invoices_and_receipts_cancel'), action: { kind: 'open_stripe_billing_portal' as const, label: t('cms.manage_billing') } }] : []),
      { id: 'pricing', group: 'billing', label: t('cms.pricing'), icon: 'i-lucide-tag', external_url: `${new URL(event.req.url).origin}/pricing` },
    ] }
}
