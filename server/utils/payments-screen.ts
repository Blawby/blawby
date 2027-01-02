import { HTTPError, type H3Event } from 'nitro'
import { prepareConnect } from '~/server/utils/connect-payout'
import { assertUnpaidReader, unpaidBookings, unpaidQuery, type UnpaidRow } from '~/server/domain/unpaid'
import { requestedFrom, type MemberPane, type MemberResources } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import { PAYMENTS_FEE_RATE, PAYMENTS_FEE_TERMS_ANCHOR, PAYMENTS_FEE_TERMS_PATH, PAYMENTS_FEE_TERMS_VERSION, PAYMENTS_PRICING_ANCHOR, SURCHARGE_POLICY, ratePercent } from '~/shared/billing-model'
import { openedFrom } from '~/shared/dashboard-route'
import { hasPayments, paymentsSetup } from '~/shared/offers'
import { normalizeVertical, type OrganizationVertical } from '~/utils/vertical-copy'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import type { CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { paymentsScreenEndpoint } from '~/shared/catalog-routes'
import { bookingConversationOrRecordPath } from '~/shared/messages-contract'
import { connectStatusPresentation, paymentMoney } from '~/shared/payment-display'
import { platformText } from '~/shared/platform-locales'
import { prepareOrganizationPlan } from '~/server/utils/billing-access'
import { getPlanEntitlements } from '~/server/utils/billing-entitlements'
import { publishedPaymentTermsQuery } from '~/server/utils/content/pages'
import { connectStatus } from '~/server/utils/stripe-connect'
import { platformOrigin } from '~/server/utils/dashboard-notification-links'
import { formatCalendarDate, localDateAt } from '~/utils/timezone'

export type PaymentsLeaf = 'index' | 'payout-method' | 'surcharge' | 'unpaid'
export const PAYMENTS_LEAVES: readonly PaymentsLeaf[] = ['index', 'payout-method', 'surcharge', 'unpaid']

const HELP_ARTICLES = [
  ['cms.when_you_ll_get_your_payout', '/docs/when-youll-get-your-payout'],
  ['cms.how_refunds_work', '/docs/how-refunds-work'],
  ['cms.fees_and_invoices', '/docs/fees-and-invoices'],
  ['cms.disputes', '/docs/disputes'],
  ['cms.changing_your_bank_account', '/docs/changing-your-bank-account'],
] as const

/** The Need help links under every money screen, as a group of rows that open the published articles. */
export function paymentsHelp(locale: string): { group: { id: string; label: string }; rows: CatalogRow[] } {
  return {
    group: { id: 'help', label: platformText(locale, 'cms.need_help') },
    rows: HELP_ARTICLES.map(([key, path]) => ({ id: path, label: platformText(locale, key), external_url: `https://blawby.com${path}`, group: 'help' })),
  }
}

/** Stripe's Express Dashboard, where payouts, the balance, the bank account and the payout schedule are: its one-time login link is made when the row is tapped. An account the business used before is named by its ID. */
export function stripeDashboardRow(locale: string, slug: string, stripeAccountId?: string): CatalogRow {
  const label = platformText(locale, stripeAccountId ? 'cms.previous_stripe_account' : 'cms.open_stripe_dashboard')
  return { id: stripeAccountId ? `stripe-dashboard-${stripeAccountId}` : 'stripe-dashboard', label, icon: 'i-lucide-credit-card',
    action: { kind: 'request', label, requests: [{ path: `/api/dashboard/connect/dashboard?${new URLSearchParams({ org: slug })}`, method: 'POST', ...(stripeAccountId ? { body: { stripe_account_id: stripeAccountId } } : {}) }], open_response_url: 'url' } }
}

/** The accounts payments were taken on before the fee method changed, each with its own balance, refunds and payouts at Stripe. */
export const previousStripeDashboardRows = (locale: string, slug: string, timezone: string, accounts: Array<{ stripe_account_id: string; retained_at: string }>) => accounts.map(account => ({
  ...stripeDashboardRow(locale, slug, account.stripe_account_id),
  summary: platformText(locale, 'cms.previous_stripe_account_detail', { value_1: formatCalendarDate(localDateAt(new Date(account.retained_at), timezone), locale, { month: 'long', day: 'numeric', year: 'numeric' }) }),
}))

/** Where the money comes from and goes to: Stripe Connect's setup, the card surcharge and who still owes, read from D1 alone in the screen's batch. */
export function paymentsScreenPane(event: H3Event, slug: string, leaf: PaymentsLeaf, opened: Record<string, unknown> = {}): MemberPane<CatalogScreenDocument> {
  const connect = prepareConnect()
  // Who still owes is read for the index and its own leaf; the readers it is not shown to are refused before its rows are used.
  const detail = leaf === 'payout-method' ? [publishedPaymentTermsQuery, prepareOrganizationPlan({ sql: BATCH_VIEWER.organization }).query,
    { query: `SELECT stripe_account_id, retained_at FROM payment_servicing_tenants WHERE organization_id = ${BATCH_VIEWER.organization} ORDER BY retained_at DESC`, params: [] }]
    : leaf === 'index' || leaf === 'unpaid' ? [unpaidQuery({ sql: BATCH_VIEWER.organization }, undefined, BATCH_VIEWER)] : []
  return { slug, statements: [...connect.queries, ...detail], read: resources => paymentsScreen(event, slug, leaf, resources, connect, opened),
    // Payments opens how the business gets paid beside it, its first row.
    ...leaf === 'index' ? { opens: `/dashboard/${encodeURIComponent(slug)}/payments/payout-method` } : {} }
}

async function paymentsScreen(event: H3Event, slug: string, leaf: PaymentsLeaf, resources: MemberResources, connect: ReturnType<typeof prepareConnect>, opened: Record<string, unknown>): Promise<CatalogScreenDocument> {
  const unpaidOf = async () => {
    await assertUnpaidReader({ organizationId: resources.organization.id, role: resources.organization.role })
    const rows = resources.rows.at(-1)!.results as UnpaidRow[]
    const images = new Map(rows.map(row => [row.id, row.guest_image_url]))
    return unpaidBookings(rows).map(row => ({ ...row, guest_image_url: images.get(row.booking_id) ?? null }))
  }
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, key, values)
  const base = `/dashboard/${encodeURIComponent(slug)}/payments`
  const link = (id: string) => ({ to: `${base}/${id}`, document: { kind: 'catalog_screen' as const, endpoint: paymentsScreenEndpoint(slug, id as PaymentsLeaf) } })
  const org = `?${new URLSearchParams({ org: slug })}`

  if (leaf === 'unpaid') {
    const bookings = await unpaidOf()
    return { title: t('cms.payments_to_collect'), lead: t('cms.rent_past_its_due_day_stays_that_began_unpaid_and_deposits_or'), presentation: dashboardPresentation, fields: [],
      empty_title: t('cms.no_overdue_payments'), empty_illustration: '/images/empty-states/payments.webp',
      rows: bookings.map(row => ({ id: row.booking_id, label: row.guest_name ?? t('cms.no_name_recorded'), ...(row.guest_name ? { avatar: true, image: row.guest_image_url } : { icon: 'credit-card' }), status: 'error' as const,
        lines: [
          [row.product_name, row.unit === 'slot' ? row.location_title ?? 'Online' : null].filter(Boolean).join(' · '),
          t('cms.value_1_since_value_2', { value_1: row.items.map(item => item.label).join(', '), value_2: formatCalendarDate(row.owed_since, locale, { month: 'short', day: 'numeric' }) }),
        ],
        value: paymentMoney(row.owed_minor, row.currency, locale), to: bookingConversationOrRecordPath(slug, row.booking_id, row.conversation_id) })) }
  }

  const { can_manage: canManage, account, countries, suggested_country } = await connect.read(resources)
  const vertical = normalizeVertical(resources.organization.vertical) as OrganizationVertical
  if (!hasPayments(vertical, Boolean(account))) throw new HTTPError({ statusCode: 404, message: 'Page not found' })

  if (leaf === 'surcharge') {
    if (account?.status !== 'ready') throw new HTTPError({ statusCode: 404, message: 'Page not found' })
    const rate = account.surcharge_basis_points
    const { minimum_basis_points: min, maximum_basis_points: max } = SURCHARGE_POLICY
    const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 })
    const range = t('cms.surcharge_rate_range', { value_1: percent.format(min / 10_000), value_2: percent.format(max / 10_000) })
    return { title: t('cms.card_surcharge'), lead: t('cms.pass_credit_card_fees_on_to_the_buyer_the_surcharge_is_shown_before_they_pay'), presentation: dashboardPresentation,
      fields: [{ key: 'basis_points', label: t('cms.surcharge_rate'), hint: range, kind: 'money', suffix: '%', invalid_label: t('cms.enter_a_valid_percentage'), minor_digits: 2, min, max, value: rate === null ? '' : String(rate / 100), disabled: !canManage }],
      rows: rate === null || !canManage ? [] : [{ id: 'off', label: t('cms.surcharging_is_on_at_value_1', { value_1: rate / 100 }),
        action: { kind: 'request', label: t('cms.turn_off'), requests: [{ path: `/api/dashboard/connect/surcharge${org}`, method: 'POST', body: { basis_points: null } }] } }],
      ...(canManage ? { save_label: rate === null ? t('cms.turn_on_surcharge') : t('cms.save_rate'),
        allow_unchanged: false, commit: { kind: 'submit_request', path: `/api/dashboard/connect/surcharge${org}`, method: 'POST' } } : {}) }
  }

  if (leaf === 'payout-method') {
    // Opened from an offer or a payment to collect, the sheet keeps where it came from through Stripe and back, and Done closes to it.
    const from = requestedFrom(slug, opened.from)
    const state = connectStatus(account)
    const status = connectStatusPresentation(state, locale)
    const ready = state === 'ready'
    // Submitted and with Stripe: there is nothing for the business to do, so the screen says so and offers no setup.
    const reviewing = state === 'pending_review'
    const termsPublished = resources.rows[connect.queries.length]!.results.length === 1
    // The plan checkout reads. Without payments in it setup starts at their introduction, which leads to the upgrade; back from paying for that,
    // the plan is on once Better Auth has heard from Stripe, whose event reads the screen again.
    const entitled = getPlanEntitlements(prepareOrganizationPlan({ sql: BATCH_VIEWER.organization }).read(resources.rows[connect.queries.length + 1]!, resources.organization.id)).payments === true
    const setup = paymentsSetup({ vertical, connected: Boolean(account), entitled })
    const paid = !entitled && opened.success === 'true'
    const introduction = `/dashboard/${encodeURIComponent(slug)}/billing/payments?${new URLSearchParams({ from: from ?? 'payments', ...(opened.return_to === 'app' ? { return_to: 'app' } : {}), ...(typeof opened.country === 'string' ? { country: opened.country } : {}) })}`
    const enrollmentUnavailable = entitled && !account && !termsPublished
    const choices = canManage && entitled && !enrollmentUnavailable && !account?.stripe_account_id ? { countries, suggested_country: countries.find(code => code === opened.country) ?? suggested_country } : null
    const names = new Intl.DisplayNames([locale], { type: 'region' })
    const rows: CatalogRow[] = []
    if (paid) rows.push({ id: 'returned', status: 'success', label: t('cms.payment_is_processing_your_plan_will_activate_after_stripe_confirms_the_subscription') })
    if (account) rows.push({ id: 'status', label: status.label, summary: status.description,
      ...(ready ? { status: 'success' as const } : state === 'action_required' || state === 'restricted' ? { status: 'error' as const } : {}) })
    if (canManage && ready) rows.push({ ...stripeDashboardRow(locale, slug), summary: t('cms.manage_your_stripe_account_and_payouts') })
    if (account) rows.push({ id: 'fee-mode', label: t('cms.payment_fee_method'), value: t(account.fee_mode === 'standard' ? 'cms.payment_fees_standard' : 'cms.payment_fees_separate') })
    if (canManage) rows.push(...previousStripeDashboardRows(locale, slug, resources.organization.timezone, resources.rows[connect.queries.length + 2]!.results as Array<{ stripe_account_id: string; retained_at: string }>))
    const disclosures = canManage && entitled && !account
      ? {
        link_cards_before_fields: true as const,
        link_cards: [
          { id: 'payment-terms', title: t('cms.blawby_payment_terms'), path: `${PAYMENTS_FEE_TERMS_PATH}#${PAYMENTS_FEE_TERMS_ANCHOR}` },
          { id: 'pricing', title: t('cms.view_pricing_and_fees'), path: `/pricing#${PAYMENTS_PRICING_ANCHOR}` },
        ].map(({ id, title, path }) => ({
          id, title, url: new URL(path, platformOrigin(resources.env)).href, labelled: true as const,
          open_label: t('cms.open'), copy_label: t('cms.copy'), copied_label: t('cms.copied'), copy_error: t('cms.copy_failed_select_the_link'),
        })),
      } : {}
    const help = paymentsHelp(locale)
    const form: Partial<CatalogScreenDocument> = !canManage || ready || reviewing || enrollmentUnavailable || paid || setup === 'none' ? {}
      : setup === 'upgrade' ? { pinned_action: { id: 'next', label: t('cms_metadata.today.set_up_payments'), to: introduction } }
      : { save_label: account ? status.action : t('cms.verify_your_business'),
        commit: { kind: 'submit_request', path: `/api/dashboard/connect${org}`, method: 'POST', return_key: 'onboarding_url', 
          // Opened from the iPhone app: Stripe hands the host back there.
          base: { ...(!account ? { fee_terms_version: PAYMENTS_FEE_TERMS_VERSION } : {}), ...(opened.return_to === 'app' ? { return_to: 'app' } : {}), ...(from ? { from } : {}) } } }
    const flow: Partial<CatalogScreenDocument> = !from ? {} : ready || reviewing ? { back_to: openedFrom(slug, from), done_label: t('cms.done') }
      : { ...(!account ? { back_to: introduction } : {}), save_full_width: true }
    return { title: t('cms.how_you_get_paid'), presentation: dashboardPresentation,
      lead: enrollmentUnavailable ? t('cms.payment_terms_not_yet_published')
        : ready ? t('cms.your_money_goes_to_the_bank_account_on_file_with_stripe') : reviewing || paid || setup === 'none' ? undefined : t('cms.add_a_payout_method_with_stripe_to_receive_your_earnings'),
      fields: choices ? [{ key: 'country', label: t('cms.business_country'), hint: t('cms.where_your_business_is_legally_established_only_countries_supported_for_stripe_online'), kind: 'select', value: choices.suggested_country ?? '',
        choices: choices.countries.map(code => ({ value: code, label: names.of(code) ?? code })).sort((a, b) => a.label.localeCompare(b.label, locale)) },
        ...(!account ? [
          { key: 'fee_mode', label: t('cms.payment_fee_method'), kind: 'radio' as const, value: 'standard', clears: ['accept_fee_terms'], choices: [
            { value: 'standard', label: t('cms.payment_fees_standard'), description: t('cms.payment_fees_standard_detail') },
            { value: 'separate', label: t('cms.payment_fees_separate'), description: t('cms.payment_fees_separate_detail', { value_1: ratePercent(PAYMENTS_FEE_RATE) }) },
          ] },
          { key: 'accept_fee_terms', label: t('cms.accept_blawby_payment_terms'), kind: 'toggle' as const, inline_toggle: true as const, value: 'false' },
        ] : []),
      ] : [],
      rows: [...rows.map(row => ({ ...row, group: 'main' })), ...help.rows], groups: [{ id: 'main', label: '' }, { id: 'help', label: help.group.label }], ...disclosures, ...form, ...flow }
  }

  const unpaid = await unpaidOf()
  const help = paymentsHelp(locale)
  const rows: CatalogRow[] = [
    { id: 'payout-method', label: account ? t('cms.how_you_get_paid') : t('cms.accept_online_payments'), ...link('payout-method'),
      summary: connectStatusPresentation(connectStatus(account), locale).description, ...(account ? { status: account.status === 'ready' ? 'success' as const : 'neutral' as const } : {}) },
    ...(account?.status === 'ready' ? [{ id: 'surcharge', label: t('cms.card_surcharge'), ...link('surcharge'),
      summary: account.surcharge_basis_points === null ? t('cms.off_pass_credit_card_fees_on_to_the_buyer') : t('cms.on_at_value_1', { value_1: account.surcharge_basis_points / 100 }) }] : []),
    ...(unpaid.length ? [{ id: 'unpaid', label: t('cms.payments_to_collect'), ...link('unpaid'),
      summary: t('cms.value_1_value_2_an_overdue_payment', { value_1: unpaid.length, value_2: unpaid.length === 1 ? t('cms.booking_has') : t('cms.bookings_have') }) }] : []),
    { id: 'pricing', label: t('cms.view_pricing_and_fees'), external_url: `${new URL(event.req.url).origin}/pricing`, group: 'help' },
  ]
  return { title: t('cms.payments'), presentation: dashboardPresentation, fields: [], rows: [...rows.map(row => row.group ? row : { ...row, group: 'main' }), ...help.rows], groups: [{ id: 'main', label: '' }, { id: 'help', label: help.group.label }], auto_open: rows[0]?.to }
}
