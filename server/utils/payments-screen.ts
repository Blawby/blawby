import { HTTPError, type H3Event } from 'nitro'
import { serverFetch } from 'nitro/app'
import type { ConnectPayoutMethod } from '~/server/api/dashboard/connect/index.get'
import { getDashboardContext } from '~/server/utils/dashboard-context'
import { roleAllows } from '~/server/utils/member-access'
import { applicationLocale } from '~/server/utils/localization'
import type { StripeConnectedAccount } from '~/server/utils/stripe-connect'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { paymentsScreenEndpoint, type CatalogRow, type CatalogScreenDocument } from '~/shared/catalog-screen'
import { bookingConversationOrRecordPath } from '~/shared/messages-contract'
import { connectStatusPresentation, paymentMoney } from '~/shared/payment-display'
import { platformText } from '~/shared/platform-locales'
import type { UnpaidBooking } from '~/shared/unpaid'
import { formatCalendarDate } from '~/utils/timezone'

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

export async function readDashboardApi<T>(event: H3Event, slug: string, path: string, method: 'GET' | 'POST' = 'GET', params: Record<string, string> = {}): Promise<T> {
  // A nested request carries the Workers runtime of the one it answers, or the route finds no D1 binding.
  const request = Object.assign(new Request(new URL(`${path}?${new URLSearchParams({ org: slug, ...params })}`, event.url.origin), { method, headers: event.req.headers }), { runtime: event.req.runtime })
  const response = await serverFetch(request)
  if (!response.ok) throw new HTTPError({ statusCode: response.status, statusMessage: `${path} failed`, data: await response.json().catch(() => undefined) })
  return await response.json() as T
}

interface Connect { account: StripeConnectedAccount | null; payout: ConnectPayoutMethod | null }

const SCHEDULES: Record<string, string> = {
  daily: 'cms.available_funds_sent_daily', weekly: 'cms.available_funds_sent_weekly', monthly: 'cms.available_funds_sent_monthly',
}

/** Where the money comes from and goes to: Stripe Connect's payout setup, the card surcharge and who still owes. Every figure is read from the endpoints those screens already share. */
export async function readPaymentsScreen(event: H3Event, slug: string, leaf: PaymentsLeaf): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, key, values)
  const { organization } = await getDashboardContext(event, { organizationSlug: slug })
  const base = `/dashboard/${encodeURIComponent(slug)}/payments`
  const link = (id: string) => ({ to: `${base}/${id}`, document: { kind: 'catalog_screen' as const, endpoint: paymentsScreenEndpoint(slug, id as PaymentsLeaf) } })
  const org = `?${new URLSearchParams({ org: slug })}`

  if (leaf === 'unpaid') {
    const { bookings } = await readDashboardApi<{ bookings: UnpaidBooking[] }>(event, slug, '/api/dashboard/payments/unpaid')
    return { title: t('cms.payments_to_collect'), lead: t('cms.rent_past_its_due_day_stays_that_began_unpaid_and_deposits_or'), presentation: dashboardPresentation, fields: [],
      empty_title: t('cms.no_overdue_payments'), empty_illustration: '/images/empty-states/payments.webp',
      rows: bookings.map(row => ({ id: row.booking_id, label: row.guest_name ?? t('cms.no_name_recorded'), icon: 'credit-card', status: 'error' as const,
        lines: [
          [row.product_name, row.unit === 'slot' ? row.location_title ?? 'Online' : null].filter(Boolean).join(' · '),
          t('cms.value_1_since_value_2', { value_1: row.items.map(item => item.label).join(', '), value_2: formatCalendarDate(row.owed_since, locale, { month: 'short', day: 'numeric' }) }),
        ],
        value: paymentMoney(row.owed_minor, row.currency, locale), to: bookingConversationOrRecordPath(slug, row.booking_id, row.conversation_id) })) }
  }

  const canManage = await roleAllows({ ...organization, permissions: { payments: ['integration'] } })
  let { account, payout } = await readDashboardApi<Connect>(event, slug, '/api/dashboard/connect')
  // Coming back from Stripe's onboarding, or while it is still reviewing: ask Stripe where the account stands.
  if (account?.stripe_account_id && account.status !== 'ready' && canManage) {
    account = (await readDashboardApi<{ account: StripeConnectedAccount }>(event, slug, '/api/dashboard/connect/status', 'POST')).account
    payout = (await readDashboardApi<Connect>(event, slug, '/api/dashboard/connect')).payout
  }

  if (leaf === 'surcharge') {
    if (account?.status !== 'ready') throw new HTTPError({ statusCode: 404, message: 'Page not found' })
    const rate = account.surcharge_basis_points
    return { title: t('cms.card_surcharge'), lead: t('cms.pass_credit_card_fees_on_to_the_buyer_the_surcharge_is_shown_before_they_pay'), presentation: dashboardPresentation,
      fields: [{ key: 'basis_points', label: t('cms.surcharge_rate'), hint: t('cms.percent_of_the_amount_up_to_stripe_s_cap_for_the_card'), kind: 'money', minor_digits: 2, value: rate === null ? '' : String(rate / 100), disabled: !canManage }],
      rows: rate === null || !canManage ? [] : [{ id: 'off', label: t('cms.surcharging_is_on_at_value_1', { value_1: rate / 100 }),
        action: { kind: 'request', label: t('cms.turn_off'), requests: [{ path: `/api/dashboard/connect/surcharge${org}`, method: 'POST', body: { basis_points: null } }] } }],
      ...(canManage ? { save_label: rate === null ? t('cms.turn_on_surcharge') : t('cms.save_rate'),
        commit: { kind: 'submit_request', path: `/api/dashboard/connect/surcharge${org}`, method: 'POST' } } : {}) }
  }

  if (leaf === 'payout-method') {
    const status = connectStatusPresentation(account?.status, locale)
    const needsCountry = !account?.stripe_account_id
    const choices = canManage && needsCountry ? await readDashboardApi<{ countries: string[]; suggested_country: string | null }>(event, slug, '/api/dashboard/connect/countries') : null
    const names = new Intl.DisplayNames([locale], { type: 'region' })
    const rows: CatalogRow[] = []
    if (payout) {
      rows.push({ id: 'bank', label: t('cms.bank_account'), icon: 'landmark', badge: { label: t('cms.default'), tone: 'neutral' },
        summary: `${payout.bank_name ?? t('cms.bank_account')}, ••••${payout.last4} (${payout.currency})` })
      rows.push({ id: 'schedule', label: t(SCHEDULES[payout.schedule.interval] ?? 'cms.available_funds_sent_when_you_ask') })
    }
    if (account?.requirements.length) rows.push({ id: 'requirements', label: t('cms.stripe_needs_more_information'), summary: status.description, status: 'error' })
    else if (account && account.status !== 'ready') rows.push({ id: 'status', label: status.label, summary: status.description })
    const help = paymentsHelp(locale)
    const form: Partial<CatalogScreenDocument> = !canManage ? {}
      : account?.status === 'ready' ? { save_label: payout ? t('cms.edit') : t('cms.add_payout_method'),
        commit: { kind: 'submit_request', path: `/api/dashboard/connect/dashboard${org}`, method: 'POST', return_key: 'url' } }
        : { save_label: account ? account.status === 'creation_failed' ? t('cms.retry_stripe_setup') : t('cms.continue_stripe_setup') : t('cms.add_payout_method'),
          commit: { kind: 'submit_request', path: `/api/dashboard/connect${org}`, method: 'POST', return_key: 'onboarding_url' } }
    return { title: t('cms.how_you_get_paid'), presentation: dashboardPresentation,
      lead: payout ? t('cms.your_money_goes_to_the_bank_account_on_file_with_stripe') : t('cms.add_a_payout_method_with_stripe_to_receive_your_earnings'),
      fields: choices ? [{ key: 'country', label: t('cms.business_country'), hint: t('cms.where_your_business_is_legally_established_only_countries_supported_for_stripe_online'), kind: 'select', value: choices.suggested_country ?? '',
        choices: choices.countries.map(code => ({ value: code, label: names.of(code) ?? code })).sort((a, b) => a.label.localeCompare(b.label, locale)) }] : [],
      rows: [...rows, ...help.rows], groups: [{ id: 'help', label: help.group.label }], ...form }
  }

  const unpaid = (await readDashboardApi<{ bookings: UnpaidBooking[] }>(event, slug, '/api/dashboard/payments/unpaid')).bookings
  const help = paymentsHelp(locale)
  const rows: CatalogRow[] = [
    { id: 'payout-method', label: account ? t('cms.how_you_get_paid') : t('cms.accept_online_payments'), ...link('payout-method'),
      ...(payout ? { summary: `${payout.bank_name ?? t('cms.bank_account')}, ••••${payout.last4} (${payout.currency})`, status: 'success' as const }
        : { summary: connectStatusPresentation(account?.status, locale).description, ...(account ? { status: 'neutral' as const } : {}) }) },
    ...(account?.status === 'ready' ? [{ id: 'surcharge', label: t('cms.card_surcharge'), ...link('surcharge'),
      summary: account.surcharge_basis_points === null ? t('cms.off_pass_credit_card_fees_on_to_the_buyer') : t('cms.on_at_value_1', { value_1: account.surcharge_basis_points / 100 }) }] : []),
    ...(unpaid.length ? [{ id: 'unpaid', label: t('cms.payments_to_collect'), ...link('unpaid'),
      summary: t('cms.value_1_value_2_an_overdue_payment', { value_1: unpaid.length, value_2: unpaid.length === 1 ? t('cms.booking_has') : t('cms.bookings_have') }) }] : []),
    { id: 'pricing', label: t('cms.view_pricing_and_fees'), external_url: `${new URL(event.req.url).origin}/pricing`, group: 'help' },
  ]
  return { title: t('cms.payments'), presentation: dashboardPresentation, fields: [], rows: [...rows, ...help.rows], groups: [{ id: 'help', label: help.group.label }], auto_open: rows[0]?.to }
}
