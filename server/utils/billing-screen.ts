import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { requestedFrom, type MemberPane } from '~/server/utils/dashboard-context'
import { applicationLocale } from '~/server/utils/localization'
import { prepareBillingDocument, serviceRequirements } from '~/server/utils/billing-read'
import { flatServicesFromRows } from '~/server/utils/flat-services'
import { servicesFromRows } from '~/server/utils/organization-services'
import type { CatalogRow, CatalogScreenDocument, CatalogScreenAction } from '~/shared/catalog-screen'
import { billingScreenEndpoint, type BillingLeaf } from '~/shared/catalog-routes'
import { BASIC_HOMES, BUSINESS_ADDITIONS, BUSINESS_PLAN_ID, FLAT_SERVICES, GROWTH_PLAN_ID, HOME_PRICE, PAID_PLAN_PRICES, SERVICE_PRICES, STARTER_PLAN_ID, billingPlanActions, billingServiceScreen, formatPlanPrice, formatPlanRecurring, isFlatService, isNewSalePlan, ratePercent, serviceLeaf, PAYMENTS_FEE_RATE, services as servicesRegistry, type FlatService } from '~/shared/billing-model'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { offers, planFeature, type OfferId } from '~/shared/offers'
import { connectStatusPresentation } from '~/shared/payment-display'
import { platformText } from '~/shared/platform-locales'
import { classifyStripePlanChange } from '~/shared/stripe-ga4'
import { VERTICAL_PRODUCT_KINDS } from '~/config/cms-registry'
import { formatTimestamp } from '~/utils/timezone'

export const BILLING_LEAVES: readonly BillingLeaf[] = ['index', 'upgrade', 'change', 'payments', 'managed-ads', 'strategy', 'account-executive']

const PLAN_NAMES: Record<string, string> = { [STARTER_PLAN_ID]: 'cms.basic_plan_name', [GROWTH_PLAN_ID]: 'cms.growth_plan_name', [BUSINESS_PLAN_ID]: 'cms.business_plan_name', commerce: 'cms.commerce_plan_name', marketing: 'cms.marketing_plan_name' }
const ADDITIONS: Record<string, [string, string | null]> = {
  'payments': ['cms.online_payments_and_direct_stay_booking', null],
  'google-ads': ['cms.google_ads_campaigns', 'cms.list_and_inspect_campaigns_create_search_campaigns_and_update_status_or_budgets'],
  'calendar-sync': ['cms.google_calendar_sync', 'cms.busy_on_your_calendar_booked_out_on_your_website_new_bookings_show_up_on_your_calendar'],
  'airbnb-sync': ['cms.airbnb_sync', 'cms.reservations_nightly_rates_and_open_dates_stay_in_step_with_airbnb'],
}
const INTRODUCTIONS: Partial<Record<BillingLeaf, OfferId>> = { 'payments': 'payments', 'managed-ads': 'managed_ads', 'strategy': 'strategy', 'account-executive': 'account_executive' }
/** What turning a service on or off says, and whom it names. */
const TOGGLED: Record<'managed_ads' | FlatService, { on: string; off: string }> = {
  managed_ads: { on: 'cms.managed_ads_is_on_chris_will_be_in_touch_to_set_up_your_weekly_meeting', off: 'cms.managed_ads_is_off' },
  strategy: { on: 'cms.the_strategy_service_is_on_julia_will_be_in_touch_to_set_up_your_weekly_meeting', off: 'cms.the_strategy_service_is_off' },
  account_executive: { on: 'cms.the_account_executive_service_is_on_zach_will_be_in_touch', off: 'cms.the_account_executive_service_is_off' },
}

/** Plan and billing: the subscription Better Auth Stripe keeps and the agreements Blawby stores, in one document per screen. Cards, invoices and the schedule are Stripe's portal. */
export function billingScreenPane(event: H3Event, slug: string, leaf: BillingLeaf, firstPaint: boolean): MemberPane<CatalogScreenDocument> {
  const plan = prepareBillingDocument()
  return { slug, statements: plan.queries, read: async resources => billingScreen(event, slug, leaf, await plan.read(resources), resources.organization.timezone, firstPaint),
    // The plan screen opens a change or an upgrade beside it, chosen by its rows: every leaf reads the same rows.
    ...firstPaint && leaf === 'index' ? { opens: () => ({ slug, statements: plan.queries, read: async (resources, at) => {
      const opened = BILLING_LEAVES.find(entry => entry === new URL(at!, 'https://dashboard.local').searchParams.get('leaf'))
      if (!opened) throw new HTTPError({ statusCode: 404, message: 'Page not found' })
      return billingScreen(event, slug, opened, await plan.read(resources), resources.organization.timezone, firstPaint)
    } }) } : {} }
}

function billingScreen(event: H3Event, slug: string, leaf: BillingLeaf, document: Awaited<ReturnType<ReturnType<typeof prepareBillingDocument>['read']>>, timezone: string, firstPaint: boolean): CatalogScreenDocument {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, key, values)
  const { status: billing, homes, agreements, owner_name: owner, can_update: canUpdate, google_ads, features, vertical, payments } = document
  const services = { ...servicesFromRows(agreements), ...flatServicesFromRows(agreements) }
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
  const checkout = (plan: string, label: string, returnTo?: string): CatalogScreenAction => ({ kind: 'start_checkout', label, plan, ...(returnTo ? { return_to: returnTo } : {}) })
  const onStarter = billing.plan === STARTER_PLAN_ID && !billing.stripeSubscriptionId
  const query = getQuery(event)
  const dashboard = `/dashboard/${encodeURIComponent(slug)}`
  // The screen a sheet was opened from travels with every step to the last one, which closes to it; so do the iPhone app Stripe hands the owner back to and the country it gave.
  const from = requestedFrom(slug, query.from) ?? 'billing'
  const step = (to: string) => `${to}${to.includes('?') ? '&' : '?'}${new URLSearchParams({ from, ...(query.return_to === 'app' ? { return_to: 'app' } : {}), ...(typeof query.country === 'string' ? { country: query.country } : {}) })}`
  const chosen = leaf === 'upgrade' ? query.continue_checkout : query.checkout
  const pricingPlan = typeof chosen === 'string' && isNewSalePlan(chosen) ? chosen : undefined
  const pricingChange = pricingPlan && canUpdate && !billing.cancelAtPeriodEnd && !billing.cancelAt && !billing.stripeScheduleId
    ? classifyStripePlanChange(billing.plan, pricingPlan, Boolean(billing.stripeSubscriptionId)) : null
  const auto = pricingPlan && (pricingChange === 'upgrade' || pricingChange === 'initial_subscription')
    ? checkout(pricingPlan, t('cms.continue_to_stripe')) : undefined
  const owners = !canUpdate ? [{ id: 'owner', group: 'notice', label: [t('cms.only_the_organization_owner_can_manage_billing'), owner ? t('cms.contact_value_1_to_change_or_cancel_your_plan', { value_1: owner }) : ''].filter(Boolean).join(' ') }] : []
  // What Business adds, each led by its offer's picture.
  const additionRows = (group: string): CatalogRow[] => BUSINESS_ADDITIONS.map(row => ({ id: row.id, group, label: t(ADDITIONS[row.id]![0]), summary: ADDITIONS[row.id]![1] ? t(ADDITIONS[row.id]![1]!) : t('cms_metadata.registry.value_1_per_payment_plus_stripe_processing_fees', { value_1: ratePercent(PAYMENTS_FEE_RATE) }),
    image: planFeature(row.id.replace('-', '_') as 'payments' | 'google_ads' | 'calendar_sync' | 'airbnb_sync', locale).illustration, image_fit: 'contain' as const }))
  const stripeNote = t('cms.stripe_shows_the_total_before_you_pay')
  // A plan card: its name, price, picture and what it includes.
  const planChoice = (id: typeof GROWTH_PLAN_ID | typeof BUSINESS_PLAN_ID) => ({ value: id, label: nameOf(id), price: monthly(PAID_PLAN_PRICES[id].monthly), image: `/images/offers/${id}-plan.webp`,
    features: id === GROWTH_PLAN_ID ? [planFeature('custom_domain', locale).name, t('cms.social_publishing'), t('cms.whatsapp_booking_alerts')]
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
    const service = typeof query.service === 'string' && Object.hasOwn(INTRODUCTIONS, query.service) ? query.service as BillingLeaf : undefined
    // Bought on the way to an offer, the plan leads on to that offer's next step; bought from Plan and billing it returns there.
    const intro = service ? step(`${base}/${service}`) : undefined
    const returnTo = service === 'payments' ? step(`${dashboard}/payments/payout-method`) : intro
    const notice = [...canUpdate ? [] : [{ id: 'owners', group: 'notice', label: t('cms.owners_change_the_plan') }],
      ...query.canceled === 'true' ? [{ id: 'returned', group: 'notice', status: 'error' as const, label: t('cms.payment_was_canceled_your_plan_was_not_changed') }] : []]
    // Stripe confirmed the upgrade while its owner was still on the way here: the next step is the offer's.
    if (returnTo && billing.plan === BUSINESS_PLAN_ID) return { title: '', presentation: dashboardPresentation, rows: [], fields: [], redirect_to: returnTo }
    if (!actions.changes.some(change => change.timing === 'immediate')) throw new HTTPError({ statusCode: 404, message: t('cms.there_is_no_upgrade_for_this_plan') })
    if (onStarter && (!service || isFlatService(INTRODUCTIONS[service]))) {
      return { title: t('cms.choose_a_plan'), lead: stripeNote, presentation: dashboardPresentation, ...(intro ? { back_to: intro, save_full_width: true as const } : {}),
        fields: [{ key: 'plan', label: t('cms.plans'), kind: 'radio', value: query.plan === BUSINESS_PLAN_ID ? BUSINESS_PLAN_ID : GROWTH_PLAN_ID, disabled: !canUpdate,
          choices: [planChoice(GROWTH_PLAN_ID), planChoice(BUSINESS_PLAN_ID)] }],
        rows: notice, ...(canUpdate ? { save_label: t('cms.continue_to_stripe'), commit: { kind: 'start_checkout' as const, ...(returnTo ? { return_to: returnTo } : {}) } } : {}) }
    }
    const label = onStarter ? t('cms.continue_to_stripe') : t('cms.agree_and_upgrade_to_business')
    return { title: t('cms.upgrade_to_business'), presentation: dashboardPresentation, fields: [], ...(intro ? { back_to: intro } : {}),
      lead: t(VERTICAL_PRODUCT_KINDS[vertical].includes('stay') ? 'cms_metadata.registry.value_1_per_month_plus_value_3_per_home_per_month_value_2' : 'cms_metadata.registry.value_1_per_month_value_2', {
        value_1: formatPlanPrice(PAID_PLAN_PRICES[BUSINESS_PLAN_ID].monthly), value_3: formatPlanPrice(HOME_PRICE),
        value_2: onStarter ? stripeNote : t('cms.this_upgrade_applies_immediately_stripe_calculates_any_prorated_charge_for_the_rest') }),
      ...(pricingChange === 'upgrade' && auto ? { auto_action: auto } : {}),
      groups: [{ id: 'notice', label: '' }, { id: 'additions', label: '' }],
      rows: [...notice, ...additionRows('additions')],
      ...(canUpdate ? { pinned_action: { id: 'upgrade', label, action: checkout(BUSINESS_PLAN_ID, label, returnTo) } } : {}) }
  }

  const introduced = INTRODUCTIONS[leaf]
  if (introduced) {
    const shown = offers(vertical, locale, payments.entitled ? payments.status : null).find(item => item.id === introduced)
    if (!shown) throw new HTTPError({ statusCode: 404, message: 'Page not found' })
    const rows: CatalogRow[] = shown.benefits.map((benefit, index) => ({ id: `benefit:${index}`, group: 'about', label: benefit.title, summary: benefit.text, ...(benefit.struck ? { struck_value: benefit.struck } : {}) }))
    const introduction: CatalogScreenDocument = { title: shown.name, lead: shown.detail, artwork: shown.artwork, artwork_style: 'panel', presentation: dashboardPresentation, fields: [], rows,
      groups: [{ id: 'notice', label: '' }, { id: 'about', label: '' }, { id: 'state', label: '' }] }
    // Back from Stripe, the plan is on once Better Auth has heard from Stripe; until then its event reads the screen again.
    if (query.success === 'true') {
      const confirmed = query.plan === billing.plan
      rows.unshift({ id: 'returned', group: 'notice', status: 'success', label: confirmed ? t('cms.payment_confirmed_your_plan_has_been_updated') : t('cms.payment_is_processing_your_plan_will_activate_after_stripe_confirms_the_subscription') })
      if (!confirmed) return introduction
    }
    // A plan that cannot change now (overdue, ending or already scheduled to change) is settled first.
    const planStep = (upgrade: string, label: string): CatalogRow => billing.status === 'past_due' ? { id: 'payment_method', label: t('cms.resolve_overdue_payment'), action: portal(t('cms.resolve_overdue_payment')) }
      : actions.changes.some(change => change.timing === 'immediate') ? { id: 'next', label, to: step(upgrade) } : { id: 'plan', label: t('cms.plan_and_billing'), to: base }
    if (introduced === 'payments') {
      if (payments.entitled ? !payments.can_connect : !canUpdate) return { ...introduction, rows: [...rows, { id: 'owners', group: 'state', label: platformText(locale, 'cms.an_owner_of_value_1_can_turn_this_on_from_plan_and', { value_1: document.organization_name }) }] }
      return { ...introduction, pinned_action: payments.entitled
        ? { id: 'next', label: connectStatusPresentation(payments.status ?? undefined, locale).action, to: step(`${dashboard}/payments/payout-method`) }
        : planStep(`${base}/upgrade?service=payments`, t('cms_metadata.today.set_up_payments')) }
    }
    const registry = servicesRegistry(locale)[introduced]
    const on = Boolean(services[introduced])
    const screen = billingServiceScreen(introduced, serviceRequirements(introduced, billing, google_ads ? [google_ads] : []), { on, can_update: canUpdate, org_slug: slug, subscription_status: billing.status })
    if (!canUpdate) rows.push({ id: 'owners', group: 'state', label: t('cms.owners_turn_services_on_and_off') })
    const flat = isFlatService(introduced)
    const toggle: CatalogScreenAction = { kind: 'request', label: on ? t('cms.turn_off') : t('cms.agree_and_turn_on'),
      success_label: t(on ? TOGGLED[introduced].off : TOGGLED[introduced].on),
      requests: [{ path: `/api/dashboard/services?${new URLSearchParams({ org: slug })}`, method: 'POST', body: { service: introduced, action: on ? 'end' : 'agree', ...(flat ? { attempt: crypto.randomUUID() } : {}) } }] }
    const since = flat ? services[introduced]?.since : services.managed_ads?.agreed_at
    if (on && since) rows.push({ id: 'since', group: 'state', label: t('cms.on_since_value_1', { value_1: date(since) }), summary: registry.ending })
    if (screen.can_end) rows.push({ id: 'toggle', group: 'state', label: toggle.label, action: toggle })
    const next = screen.next_action
    const pinned: CatalogRow | undefined = screen.can_agree ? { id: 'toggle', label: toggle.label, summary: registry.consent, action: toggle }
      : next?.id === 'connect_google_ads' ? { id: 'next', label: t('cms.connect_google_ads'), to: step(next.to!) }
        : next ? planStep(next.to ?? base, t(flat ? 'cms.choose_a_plan' : 'cms.upgrade_to_business')) : undefined
    return { ...introduction, ...(pinned ? { pinned_action: pinned } : {}) }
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
  const serviceCards = (['managed_ads', ...FLAT_SERVICES] as const).map((key): CatalogRow => {
    const shown = offers(vertical, locale).find(item => item.id === key)!
    const regular = key === 'managed_ads' ? undefined : SERVICE_PRICES[key].regular
    return { id: serviceLeaf(key), label: shown.name, summary: shown.line, image: shown.illustration, image_fit: 'contain', card_style: 'banner',
      value: key === 'managed_ads' ? registry.managed_ads.price : monthly(SERVICE_PRICES[key].monthly), ...(regular ? { struck_value: monthly(regular) } : {}),
      ...(services[key] ? { badge: { label: t('cms.on'), tone: 'success' as const } } : {}), ...link(serviceLeaf(key)) }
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
  return { title: t('cms.plan_and_billing'), presentation: dashboardPresentation, fields: [], ...continuation,
    auto_open: firstPaint && canUpdate && !params.checkout && !params.success && !params.canceled && actions.changes.some(change => change.timing === 'immediate') ? link('upgrade').to : undefined,
    cards: [planCard, ...serviceCards],
    groups: [{ id: 'notice', label: '' }, { id: 'billing', label: '' }],
    rows: [...owners, ...returned, ...homesRow,
      ...(canUpdate && billing.stripeCustomerId ? [{ id: 'portal', group: 'billing', label: t('cms.manage_billing'), summary: t('cms.card_invoices_and_receipts_cancel'), action: portal(t('cms.manage_billing')) }] : []),
      { id: 'pricing', group: 'billing', label: t('cms.pricing'), icon: 'i-lucide-tag', external_url: `${new URL(event.req.url).origin}/pricing` },
    ] }
}
