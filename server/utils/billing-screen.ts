import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import type { MemberPane } from '~/server/utils/dashboard-context'
import { applicationLocale } from '~/server/utils/localization'
import { prepareBillingDocument, serviceRequirements } from '~/server/utils/billing-read'
import { strategyFromAgreement } from '~/server/utils/strategy-service'
import { servicesFromRows } from '~/server/utils/organization-services'
import { billingScreenEndpoint, type BillingLeaf, type CatalogRow, type CatalogScreenDocument, type CatalogScreenAction } from '~/shared/catalog-screen'
import { BASIC_HOMES, BUSINESS_ADDITIONS, BUSINESS_PLAN_ID, GROWTH_PLAN_ID, PAID_PLAN_PRICES, SERVICE_PRICES, STARTER_PLAN_ID, billingPlanActions, billingServiceScreen, formatPlanPrice, formatPlanRecurring, isNewSalePlan, services as servicesRegistry } from '~/shared/billing-model'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { offer, offers } from '~/shared/offers'
import { platformText } from '~/shared/platform-locales'
import { classifyStripePlanChange } from '~/shared/stripe-ga4'
import { formatTimestamp } from '~/utils/timezone'

export const BILLING_LEAVES: readonly BillingLeaf[] = ['index', 'upgrade', 'change', 'strategy', 'managed-ads']

const PLAN_NAMES: Record<string, string> = { [STARTER_PLAN_ID]: 'cms.basic_plan_name', [GROWTH_PLAN_ID]: 'cms.growth_plan_name', [BUSINESS_PLAN_ID]: 'cms.business_plan_name', commerce: 'cms.commerce_plan_name', marketing: 'cms.marketing_plan_name' }
const ADDITIONS: Record<string, [string, string | null]> = {
  'payments': ['cms.online_payments_and_direct_stay_booking', null],
  'google-ads': ['cms.google_ads_campaigns', 'cms.list_and_inspect_campaigns_create_search_campaigns_and_update_status_or_budgets'],
  'calendar-sync': ['cms.google_calendar_sync', 'cms.busy_on_your_calendar_booked_out_on_your_website_new_bookings_show_up_on_your_calendar'],
  'airbnb-sync': ['cms.airbnb_sync', 'cms.reservations_nightly_rates_and_open_dates_stay_in_step_with_airbnb'],
}
const REQUIREMENTS: Record<string, string> = {
  google_ads: 'cms.google_ads_connected', business_plan: 'cms.business_subscription', paid_plan: 'cms.active_paid_subscription',
}
const NEXT: Record<string, [string, string]> = {
  connect_google_ads: ['cms.connect_google_ads', 'cms.choose_the_google_ads_account_you_want_chris_to_manage_managed_ads_uses_accounts_billed'],
  review_plan: ['cms.review_business_plan', 'cms.business_includes_the_billing_support_for_managed_ads'],
  payment_method: ['cms.resolve_overdue_payment', 'cms.review_the_unpaid_subscription_in_stripe_before_turning_on_this_service'],
}

/** Plan and billing: the subscription Better Auth Stripe keeps and the agreements Blawby stores, in one document per screen. Cards, invoices and the schedule are Stripe's portal. */
export function billingScreenPane(event: H3Event, slug: string, leaf: BillingLeaf): MemberPane<CatalogScreenDocument> {
  const plan = prepareBillingDocument()
  return { slug, statements: plan.queries, read: async resources => billingScreen(event, slug, leaf, await plan.read(resources), resources.organization.timezone),
    // The plan screen opens a change, an upgrade or Managed Ads beside it, chosen by its rows: every leaf reads the same rows.
    ...leaf === 'index' ? { opens: () => ({ slug, statements: plan.queries, read: async (resources, at) => {
      const opened = BILLING_LEAVES.find(entry => entry === new URL(at!, 'https://dashboard.local').searchParams.get('leaf'))
      if (!opened) throw new HTTPError({ statusCode: 404, message: 'Page not found' })
      return billingScreen(event, slug, opened, await plan.read(resources), resources.organization.timezone)
    } }) } : {} }
}

function billingScreen(event: H3Event, slug: string, leaf: BillingLeaf, document: Awaited<ReturnType<ReturnType<typeof prepareBillingDocument>['read']>>, timezone: string): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, key, values)
  const { status: billing, homes, agreements, owner_name: owner, can_update: canUpdate, google_ads, features } = document
  const services = { ...servicesFromRows(agreements), strategy: strategyFromAgreement(agreements.find(row => row.service as string === 'strategy')) }
  // Better Auth schedules only Business's move to Growth at the end of the period.
  const scheduled = billing.stripeScheduleId && billing.plan === BUSINESS_PLAN_ID && billing.periodEnd ? { plan: GROWTH_PLAN_ID, at: billing.periodEnd } : null
  const actions = billingPlanActions(billing)
  const base = `/dashboard/${encodeURIComponent(slug)}/billing`
  const link = (path: string, params: Record<string, string> = {}) => {
    const search = new URLSearchParams(params)
    const to = `${base}${path ? `/${path}` : ''}${search.size ? `?${search}` : ''}`
    return { to, document: { kind: 'catalog_screen' as const, endpoint: billingScreenEndpoint(slug, (path || 'index') as BillingLeaf, params) } }
  }
  const nameOf = (id: string) => { const key = PLAN_NAMES[id]; if (!key) throw new Error(`Plan ${id} has no name`); return t(key) }
  const date = (value: string) => formatTimestamp(value, locale, timezone, { dateStyle: 'medium' })
  const monthly = (cents: number) => formatPlanRecurring(cents, 'USD')
  const portal = (label: string) => ({ kind: 'open_stripe_billing_portal' as const, label })
  const checkout = (plan: string, label: string, service?: 'managed-ads' | 'strategy'): CatalogScreenAction => ({ kind: 'start_checkout', label, plan, ...(service ? { service } : {}) })
  const onStarter = billing.plan === STARTER_PLAN_ID && !billing.stripeSubscriptionId
  const query = getQuery(event)
  const chosen = leaf === 'upgrade' ? query.continue_checkout : query.checkout
  const pricingPlan = typeof chosen === 'string' && isNewSalePlan(chosen) ? chosen : undefined
  const pricingChange = pricingPlan && canUpdate && !billing.cancelAtPeriodEnd && !billing.cancelAt && !billing.stripeScheduleId
    ? classifyStripePlanChange(billing.plan, pricingPlan, Boolean(billing.stripeSubscriptionId)) : null
  const auto = pricingPlan && (pricingChange === 'upgrade' || pricingChange === 'initial_subscription')
    ? checkout(pricingPlan, t('cms.continue_to_stripe')) : undefined
  const owners = !canUpdate ? [{ id: 'owner', group: 'notice', label: [t('cms.only_the_organization_owner_can_manage_billing'), owner ? t('cms.contact_value_1_to_change_or_cancel_your_plan', { value_1: owner }) : ''].filter(Boolean).join(' ') }] : []
  // What Business adds, each led by its offer's picture.
  const additionRows = (group: string): CatalogRow[] => BUSINESS_ADDITIONS.map(row => ({ id: row.id, group, label: t(ADDITIONS[row.id]![0]), summary: ADDITIONS[row.id]![1] ? t(ADDITIONS[row.id]![1]!) : row.summary,
    image: offers(locale).find(item => item.id === row.id.replace('-', '_'))?.illustration, image_fit: 'contain' as const }))
  const stripeNote = t('cms.stripe_shows_the_total_before_you_pay')
  // A plan card: its name, price, picture and what it includes.
  const planChoice = (id: typeof GROWTH_PLAN_ID | typeof BUSINESS_PLAN_ID) => ({ value: id, label: nameOf(id), price: monthly(PAID_PLAN_PRICES[id].monthly), image: `/images/offers/${id}-plan.webp`,
    features: id === GROWTH_PLAN_ID ? [offer('custom_domain', locale).name, t('cms.social_publishing'), t('cms.whatsapp_booking_alerts')]
      : [t('cms.everything_in_value_1', { value_1: nameOf(GROWTH_PLAN_ID) }), ...BUSINESS_ADDITIONS.map(row => row.id === 'payments' ? t('cms.payments_and_direct_stays') : t(ADDITIONS[row.id]![0]))] })

  if (leaf === 'change') {
    if (!actions.changes.some(change => change.plan === GROWTH_PLAN_ID && change.timing === 'period_end')) throw new HTTPError({ statusCode: 404, message: t('cms.there_is_no_plan_change_for_this_plan') })
    // Plan cards side by side: the plan the business is on is marked and cannot be chosen again.
    return { title: t('cms.change_plan'), presentation: dashboardPresentation, back_to: base,
      lead: billing.periodEnd ? t('cms.value_1_continues_until_value_2_then_value_3_at_value_4_without_what_is_listed_here', { value_1: nameOf(BUSINESS_PLAN_ID), value_2: date(billing.periodEnd), value_3: nameOf(GROWTH_PLAN_ID), value_4: monthly(PAID_PLAN_PRICES[GROWTH_PLAN_ID].monthly) }) : undefined,
      fields: [{ key: 'plan', label: t('cms.plans'), kind: 'radio', value: GROWTH_PLAN_ID, disabled: !canUpdate,
        choices: [planChoice(GROWTH_PLAN_ID), { ...planChoice(BUSINESS_PLAN_ID), description: t('cms.current_plan'), disabled: true as const }] }],
      rows: owners, ...(canUpdate ? { save_label: t('cms.change_to_value_1', { value_1: nameOf(GROWTH_PLAN_ID) }), commit: { kind: 'start_checkout' as const } } : {}) }
  }

  if (leaf === 'upgrade') {
    const service = query.service === 'managed-ads' || query.service === 'strategy' ? query.service : undefined
    const notice = canUpdate ? [] : [{ id: 'owners', group: 'notice', label: t('cms.owners_change_the_plan') }]
    if (!actions.changes.some(change => change.timing === 'immediate')) throw new HTTPError({ statusCode: 404, message: t('cms.there_is_no_upgrade_for_this_plan') })
    if (onStarter && service !== 'managed-ads') {
      return { title: t('cms.choose_a_plan'), lead: stripeNote, presentation: dashboardPresentation, ...(service ? { back_to: `${base}/${service}` } : {}),
        fields: [{ key: 'plan', label: t('cms.plans'), kind: 'radio', value: query.plan === BUSINESS_PLAN_ID ? BUSINESS_PLAN_ID : GROWTH_PLAN_ID, disabled: !canUpdate,
          choices: [planChoice(GROWTH_PLAN_ID), planChoice(BUSINESS_PLAN_ID)] }],
        rows: notice, ...(canUpdate ? { save_label: t('cms.continue_to_stripe'), commit: { kind: 'start_checkout' as const, ...(service ? { service } : {}) } } : {}) }
    }
    return { title: t('cms.upgrade_to_business'), presentation: dashboardPresentation, fields: [], ...(service ? { back_to: `${base}/${service}` } : {}),
      ...(pricingChange === 'upgrade' && auto ? { auto_action: auto } : {}),
      groups: [{ id: 'plan', label: nameOf(BUSINESS_PLAN_ID) }, { id: 'additions', label: t('cms.business_plan_name') }],
      rows: [...notice, { id: 'business', group: 'plan', label: nameOf(BUSINESS_PLAN_ID), value: monthly(PAID_PLAN_PRICES[BUSINESS_PLAN_ID].monthly) }, ...additionRows('additions'),
        { id: 'note', group: 'additions', label: onStarter ? stripeNote : t('cms.this_upgrade_applies_immediately_stripe_calculates_any_prorated_charge_for_the_rest') },
        ...(canUpdate ? [{ id: 'upgrade', group: 'plan', label: t('cms.agree_and_upgrade_to_business'), action: checkout(BUSINESS_PLAN_ID, t('cms.agree_and_upgrade_to_business'), service) }] : [])] }
  }

  if (leaf === 'strategy' || leaf === 'managed-ads') {
    const key = leaf === 'strategy' ? 'strategy' : 'managed_ads'
    const screen = billingServiceScreen(key, serviceRequirements(key, billing, google_ads ? [google_ads] : []), { on: Boolean(services[key]), can_update: canUpdate, org_slug: slug, subscription_status: billing.status })
    const state = { services, can_update: canUpdate, screen }
    const registry = servicesRegistry(locale)[key]
    const shown = offer(key, locale)
    const on = Boolean(state.services[key])
    const next = state.screen.next_action
    const price = leaf === 'strategy'
      ? on ? monthly(SERVICE_PRICES.strategy.monthly) : t('cms.value_1_per_month_added_to_your_plan_and_billed_with_it', { value_1: formatPlanPrice(SERVICE_PRICES.strategy.monthly) })
      : t('cms.value_1_added_to_your_plan_s_invoice', { value_1: `${registry.price[0]!.toUpperCase()}${registry.price.slice(1)}` })
    const since = leaf === 'strategy' ? state.services.strategy?.since : state.services.managed_ads?.agreed_at
    const toggle: CatalogScreenAction = { kind: 'request', label: on ? t('cms.turn_off') : t('cms.agree_and_turn_on'),
      success_label: t(leaf === 'strategy' ? on ? 'cms.the_strategy_service_is_off' : 'cms.the_strategy_service_is_on_julia_will_be_in_touch_to_set_up_your_weekly_meeting' : on ? 'cms.managed_ads_is_off' : 'cms.managed_ads_is_on_chris_will_be_in_touch_to_set_up_your_weekly_meeting'),
      requests: [{ path: `/api/dashboard/services?${new URLSearchParams({ org: slug })}`, method: 'POST', body: { service: key, action: on ? 'end' : 'agree', ...(leaf === 'strategy' ? { attempt: crypto.randomUUID() } : {}) } }] }
    // Each requirement shows whether it is met; the agreement is the small print over its primary action.
    return { title: registry.name, presentation: dashboardPresentation, fields: [],
      // Off, the next step and the agreement follow the requirements under their heading; on, they sit under On.
      groups: [{ id: 'about', label: registry.name }, { id: 'requirements', label: t('cms.service_requirements') }, ...on ? [{ id: 'state', label: t('cms.on') }] : []],
      rows: [
        { id: 'offer', group: 'about', label: shown.headline, summary: shown.line, image: shown.illustration, image_fit: 'contain', value: price },
        ...(!state.can_update ? [{ id: 'owners', group: 'about', label: t('cms.owners_turn_services_on_and_off') }] : []),
        ...state.screen.requirements.map(row => ({ id: row.id, group: 'requirements', label: REQUIREMENTS[row.id] ? t(REQUIREMENTS[row.id]!) : row.label,
          icon: row.met ? 'i-lucide-circle-check' : 'i-lucide-circle', status: row.met ? 'success' as const : 'neutral' as const })),
        ...(on && since ? [{ id: 'since', group: 'state', label: t('cms.on_since_value_1', { value_1: date(since) }), summary: registry.ending }] : []),
        ...(!on && state.can_update && next ? [{ id: next.id, group: 'requirements', label: NEXT[next.id] ? t(NEXT[next.id]![0]) : next.label, summary: NEXT[next.id] ? t(NEXT[next.id]![1]) : next.detail,
          ...(next.to ? { to: next.to } : { action: { kind: 'open_stripe_billing_portal' as const, label: NEXT[next.id] ? t(NEXT[next.id]![0]) : next.label } }) }] : []),
        // The agreement and its button are there before the requirements are met, the button off until they are.
        ...(!on && state.can_update ? [{ id: 'consent', group: 'requirements', label: registry.consent, footnote: true as const },
          { id: 'toggle', group: 'requirements', label: toggle.label, button: 'primary' as const, ...state.screen.can_agree ? { action: toggle } : { disabled: true as const } }] : []),
        ...(state.screen.can_end ? [{ id: 'toggle', group: 'state', label: toggle.label, action: toggle }] : []),
      ] }
  }

  // The plan as Better Auth keeps it: its name, its list price, the next date and a trial's end. Stripe's portal has the card and invoices.
  const params = Object.fromEntries(['success', 'plan', 'canceled', 'checkout'].flatMap(name => { const value = query[name]; return typeof value === 'string' ? [[name, value]] : [] }))
  const planName = nameOf(billing.plan)
  const price = onStarter ? t('cms.free_price') : isNewSalePlan(billing.plan) ? monthly(PAID_PLAN_PRICES[billing.plan].monthly) : undefined
  const changesTo = scheduled ? t('cms.changes_to_value_1_on_value_2', { value_1: nameOf(scheduled.plan), value_2: date(scheduled.at) }) : null
  const parts: string[] = []
  const ending = billing.cancelAt ?? (billing.cancelAtPeriodEnd ? billing.periodEnd : undefined)
  if (!onStarter) {
    if (billing.trialEnd) parts.push(t('cms.free_trial_ends_value_1', { value_1: date(billing.trialEnd) }))
    if (ending) parts.push(t('cms.ends_value_1', { value_1: date(ending) }))
    else if (billing.status === 'past_due') parts.push(t('cms.payment_past_due'))
    else if (changesTo) parts.push(changesTo)
    else if (!billing.trialEnd && billing.periodEnd && !billing.cancelAtPeriodEnd) parts.push(t('cms.renews_value_1', { value_1: date(billing.periodEnd) }))
  }
  const keep = t('cms.keep_value_1', { value_1: planName })
  const changeAtPeriodEnd = actions.changes.some(change => change.timing === 'period_end')
  const change = !canUpdate ? {} : actions.restore ? { open_label: keep, action: { kind: 'restore_subscription' as const, label: keep } }
    : onStarter ? { open_label: t('cms.choose_a_plan'), ...link('upgrade') }
      : changeAtPeriodEnd ? { open_label: t('cms.change_plan'), ...link('change') }
        : actions.changes.length ? { open_label: t('cms.upgrade_to_business'), ...link('upgrade') } : {}
  const planCard: CatalogRow = { id: 'plan', card_style: 'offer', label: planName, eyebrow: t('cms.current_plan'),
    value: price, lines: parts, image: '/images/website/storefront.webp', image_fit: 'contain', ...change }
  const registry = servicesRegistry(locale)
  const serviceCards = (['managed_ads', 'strategy'] as const).map((key): CatalogRow => {
    const shown = offer(key, locale)
    const id = key === 'managed_ads' ? 'managed-ads' : 'strategy'
    return { id, label: shown.headline, summary: shown.line, eyebrow: shown.name, image: shown.illustration, image_fit: 'contain', card_style: 'banner',
      value: key === 'managed_ads' ? registry.managed_ads.price : monthly(SERVICE_PRICES.strategy.monthly),
      ...(services[key] ? { badge: { label: t('cms.on'), tone: 'success' as const } } : {}), ...link(id) }
  })
  const homesRow = features.includes('stays') ? (() => {
    const counted = `${t('cms.value_1_live', { value_1: homes.used })} · ${t(homes.drafts === 1 ? 'cms.value_1_draft' : 'cms.value_1_drafts', { value_1: homes.drafts })}`
    return [{ id: 'homes', group: 'billing', label: t('cms.homes'), summary: onStarter ? `${counted} · ${t('cms.this_plan_includes_value_1', { value_1: BASIC_HOMES })}` : counted }]
  })() : []
  const returned = params.success === 'true' ? [{ id: 'returned', group: 'notice', status: 'success' as const,
    label: params.plan && billing.plan === params.plan ? t('cms.payment_confirmed_your_plan_has_been_updated') : t('cms.payment_is_processing_your_plan_will_activate_after_stripe_confirms_the_subscription') }]
    : params.canceled === 'true' ? [{ id: 'returned', group: 'notice', status: 'error' as const, label: t('cms.payment_was_canceled_your_plan_was_not_changed') }] : []
  // A paid upgrade opens its own leaf and continues there, without repeating the action in the parent pane.
  const continuation = pricingChange === 'upgrade' && pricingPlan && actions.changes.some(entry => entry.plan === pricingPlan && entry.timing === 'immediate')
    ? { redirect_to: link('upgrade', { continue_checkout: pricingPlan }).to }
    : auto ? { auto_action: auto } : {}
  const openedPlan = !changeAtPeriodEnd && 'to' in change ? change.to : undefined
  return { title: t('cms.plan_and_billing'), presentation: dashboardPresentation, fields: [], ...continuation,
    auto_open: canUpdate && !params.checkout ? openedPlan ?? `${base}/managed-ads` : undefined,
    cards: [planCard, ...serviceCards],
    groups: [{ id: 'notice', label: '' }, { id: 'billing', label: '' }],
    rows: [...owners, ...returned, ...homesRow,
      ...(canUpdate && billing.stripeCustomerId ? [{ id: 'portal', group: 'billing', label: t('cms.manage_billing'), summary: t('cms.card_invoices_and_receipts_cancel'), action: portal(t('cms.manage_billing')) }] : []),
      { id: 'pricing', group: 'billing', label: t('cms.pricing'), icon: 'i-lucide-tag', external_url: `${new URL(event.req.url).origin}/pricing` },
    ] }
}
