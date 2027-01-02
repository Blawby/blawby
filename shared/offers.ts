import { memoize } from './memoize'
import { platformText } from '~/shared/platform-locales'
import { BUSINESS_PLAN_ID, GROWTH_PLAN_ID, HOME_PRICE, PAID_PLAN_PRICES, PAYMENTS_FEE_RATE, formatPlanPrice, ratePercent, services, type FlatService, type NewSalePlanId } from './billing-model'
import type { CatalogRow } from './catalog-screen'
import { connectStatusPresentation } from './payment-display'
import type { StripeConnectStatus } from '~/server/utils/stripe-connect'
import { VERTICAL_PRODUCT_KINDS } from '~/config/cms-registry'
import type { OrganizationVertical } from '~/utils/vertical-copy'

/**
 * What Blawby offers a business: a capability of a plan, and the things sold with a card and an introduction (Blawby Payments, managed
 * ads, the strategy service and the account executive). Each is described once, here, and every surface that names one reads it.
 */
const ILLUSTRATIONS = '/images/offers'
const PAYMENTS_NAME = 'Blawby Payments'
const PAYMENTS_ILLUSTRATION = '/images/empty-states/payments.webp'

/** A capability a plan includes: its name, its picture and the plan it comes with. */
export interface PlanFeature { id: 'calendar_sync' | 'airbnb_sync' | 'google_ads' | 'custom_domain' | 'payments'; plan: NewSalePlanId; name: string; illustration: string }

export const planFeatures = memoize((locale: string = 'en'): readonly PlanFeature[] => ([
  { id: 'calendar_sync', plan: BUSINESS_PLAN_ID, name: platformText(locale, 'cms.google_calendar_sync'), illustration: '/images/empty-states/calendar.webp' },
  { id: 'airbnb_sync', plan: BUSINESS_PLAN_ID, name: platformText(locale, 'cms.airbnb_sync'), illustration: '/images/empty-states/homes.webp' },
  { id: 'google_ads', plan: BUSINESS_PLAN_ID, name: platformText(locale, 'cms_metadata.registry.google_ads_campaigns_d20a63'), illustration: `${ILLUSTRATIONS}/megaphone.webp` },
  { id: 'payments', plan: BUSINESS_PLAN_ID, name: PAYMENTS_NAME, illustration: PAYMENTS_ILLUSTRATION },
  { id: 'custom_domain', plan: GROWTH_PLAN_ID, name: platformText(locale, 'cms_metadata.registry.your_own_domain_27457c'), illustration: `${ILLUSTRATIONS}/pen.webp` },
]), { getKey: (locale: string = 'en') => locale })

export function planFeature(id: PlanFeature['id'], locale = 'en'): PlanFeature {
  const found = planFeatures(locale).find(item => item.id === id)
  if (!found) throw new Error(`Unknown plan feature ${id}`)
  return found
}

export const offerPlanName = (plan: string) => plan.charAt(0).toUpperCase() + plan.slice(1)

export function planUpgradeDestination(base: string, plan: NewSalePlanId): string {
  return `${base}/billing/upgrade?plan=${plan}`
}

export const planUpgradeLabel = (plan: NewSalePlanId, locale = 'en') => platformText(locale, 'cms.upgrade_to_value_1', { value_1: offerPlanName(plan) })

/** Google Calendar sync where a plan without it shows its place: what it brings, how it works in its dialog, and the upgrade. */
export function calendarSyncRow(locale: string, base: string): CatalogRow {
  const { id, plan, name, illustration } = planFeature('calendar_sync', locale)
  return {
    id, label: platformText(locale, 'cms_metadata.registry.never_get_double_booked_da4f4b'), card_style: 'offer', image: illustration, image_fit: 'contain', image_size: 80,
    summary: platformText(locale, 'cms_metadata.registry.value_1_comes_with_value_2_309f97', { value_1: name, value_2: offerPlanName(plan) }),
    dialog: {
      title: platformText(locale, 'cms.how_value_1_works', { value_1: name }),
      steps: [
        { icon: 'i-lucide-calendar', symbol: 'calendar', label: platformText(locale, 'cms_metadata.registry.connect_your_calendar_9bcb1c'), detail: platformText(locale, 'cms_metadata.registry.each_team_member_connects_google_once_only_busy_times_are_read_never_1ce678') },
        { icon: 'i-lucide-circle-check', symbol: 'checkmark.circle', label: platformText(locale, 'cms_metadata.registry.busy_means_booked_out_548586'), detail: platformText(locale, 'cms_metadata.registry.clients_only_see_times_when_the_right_person_is_actually_free_697085') },
        { icon: 'i-lucide-refresh-cw', symbol: 'arrow.clockwise', label: platformText(locale, 'cms_metadata.registry.bookings_land_on_your_calendar_df9df3'), detail: platformText(locale, 'cms_metadata.registry.every_new_booking_appears_in_google_move_it_there_and_it_moves_ae5f5b') },
      ],
      action: { label: planUpgradeLabel(plan, locale), to: planUpgradeDestination(base, plan), native: 'billing' },
      price_line: platformText(locale, 'cms.value_1_is_value_2_per_month_change_or_cancel_from_plan_and_billing', { value_1: offerPlanName(plan), value_2: formatPlanPrice(PAID_PLAN_PRICES[plan].monthly) }),
    },
  }
}

export type OfferId = 'payments' | 'managed_ads' | FlatService

/** One of the offers: its card (`line`, `illustration`) and its introduction (`detail`, `artwork`, `benefits`, the last the price, with its usual price `struck` beside it where there is one). */
export interface Offer {
  id: OfferId
  name: string
  line: string
  detail: string
  illustration: string
  artwork: string
  benefits: ReadonlyArray<{ title: string; text: string; struck?: string }>
  /** The introduction, under the business's dashboard. */
  path: `billing/${'payments' | 'managed-ads' | 'strategy' | 'account-executive'}`
}

/** Who pays and for what, in the words of the business. An agency sells nothing on its website, so payments are not offered to it. */
const PAYMENTS_COPY: Record<Exclude<OrganizationVertical, 'agency'>, { line: string; as_they_book: string }> = {
  lodging: { line: 'guests_pay_on_your_website_when_they_book', as_they_book: 'guests_pay_as_they_book_b3078b' },
  restaurant: { line: 'guests_pay_on_your_website_when_they_book_or_buy', as_they_book: 'guests_pay_as_they_book_b3078b' },
  experience: { line: 'guests_pay_on_your_website_when_they_book_or_buy', as_they_book: 'guests_pay_as_they_book_b3078b' },
  service: { line: 'clients_pay_on_your_website_when_they_book_a_consultation', as_they_book: 'clients_pay_as_they_book' },
}

const STRATEGY_COPY: Record<OrganizationVertical, string> = {
  lodging: 'julia_maps_what_your_guests_search_for_and_where_you_can_win', experience: 'julia_maps_what_your_guests_search_for_and_where_you_can_win',
  restaurant: 'julia_maps_what_your_diners_search_for_and_where_you_can_win',
  service: 'julia_maps_what_your_clients_search_for_and_where_you_can_win_580116', agency: 'julia_maps_what_your_clients_search_for_and_where_you_can_win_580116',
}

/** Whether a kind of business is offered payments: one that lists something it can be paid for. */
export const offersPayments = (vertical: OrganizationVertical) => VERTICAL_PRODUCT_KINDS[vertical].length > 0

/** The offers that apply to a kind of business, in the order they are made. Once Stripe setup has started, payments says where Stripe has it (`paymentsStatus`). */
export function offers(vertical: OrganizationVertical, locale = 'en', paymentsStatus: StripeConnectStatus | null = null): Offer[] {
  const t = (key: string, values?: Record<string, string>) => platformText(locale, `cms_metadata.registry.${key}`, values)
  const { managed_ads, strategy, account_executive } = services(locale)
  const business = formatPlanPrice(PAID_PLAN_PRICES[BUSINESS_PLAN_ID].monthly)
  // Only a business that lists homes is billed for them.
  const homes = VERTICAL_PRODUCT_KINDS[vertical].includes('stay')
  const payments = offersPayments(vertical) ? PAYMENTS_COPY[vertical as keyof typeof PAYMENTS_COPY] : null
  const paymentsLine = !payments ? '' : paymentsStatus && paymentsStatus !== 'ready' ? connectStatusPresentation(paymentsStatus, locale).description : t(payments.line)
  return [
    ...payments ? [{
      id: 'payments' as const, name: PAYMENTS_NAME, line: paymentsLine, detail: paymentsLine, illustration: PAYMENTS_ILLUSTRATION, artwork: `${ILLUSTRATIONS}/payments-intro.webp`, path: 'billing/payments' as const,
      benefits: [
        { title: t(payments.as_they_book), text: t('cards_wallets_and_local_methods_with_a_receipt_they_can_find_again_00e15f') },
        { title: t('refunds_and_payouts_in_one_place_73e1ed'), text: t('earnings_shows_every_payment_refund_dispute_and_payout_8301c7') },
        { title: t('payouts_go_to_your_bank'), text: t('stripe_verifies_the_business_once') },
        { title: t('value_1_per_payment_plus_stripe_processing_fees', { value_1: ratePercent(PAYMENTS_FEE_RATE) }), text: homes
          ? t('part_of_value_1_value_2_per_month_plus_value_3_per_home_per_month', { value_1: offerPlanName(BUSINESS_PLAN_ID), value_2: business, value_3: formatPlanPrice(HOME_PRICE) })
          : t('part_of_value_1_value_2_per_month', { value_1: offerPlanName(BUSINESS_PLAN_ID), value_2: business }) },
      ],
    }] : [],
    {
      id: 'managed_ads', name: managed_ads.name, line: t('chris_hand_manages_your_campaigns_and_meets_with_you_weekly'),
      detail: t('chris_hand_manages_your_campaigns_budgets_creative_direction_and_conversion_rate_and_72a98c'),
      illustration: `${ILLUSTRATIONS}/managed-ads.webp`, artwork: `${ILLUSTRATIONS}/managed-ads-intro.webp`, path: 'billing/managed-ads',
      benefits: [
        { title: t('your_own_google_ads_account'), text: t('chris_works_in_the_account_you_already_advertise_from_6f9920') },
        { title: t('budgets_creative_and_conversion_rate_635aa7'), text: t('hand_managed_against_your_real_results_with_a_weekly_meeting_08a239') },
        { title: managed_ads.price, text: managed_ads.billing },
      ],
    },
    {
      id: 'strategy', name: strategy.name, line: t('julia_leads_your_seo_strategy_and_meets_with_you_weekly'),
      detail: t('julia_leads_your_seo_strategy_hand_writes_posts_built_to_rank_and_de3609'),
      illustration: `${ILLUSTRATIONS}/seo-strategy.webp`, artwork: `${ILLUSTRATIONS}/seo-strategy-intro.webp`, path: 'billing/strategy',
      benefits: [
        { title: t('a_strategy_for_your_market_192acf'), text: t(STRATEGY_COPY[vertical]) },
        { title: t('articles_written_to_rank_4bf3ff'), text: t('hand_written_blog_posts_published_on_your_site_5cb910') },
        { title: strategy.price, text: strategy.billing },
      ],
    },
    {
      id: 'account_executive', name: account_executive.name, line: t('zach_is_your_single_point_of_contact_with_a_monthly_call_and_report'),
      detail: t('zach_is_your_single_point_of_contact_at_blawby_requests_calls_and_reports'),
      illustration: `${ILLUSTRATIONS}/briefcase.webp`, artwork: `${ILLUSTRATIONS}/briefcase.webp`, path: 'billing/account-executive',
      benefits: [
        { title: t('up_to_4_hours_of_requested_work_each_month'), text: t('zach_works_through_the_requests_you_send_for_your_account') },
        { title: t('a_monthly_call_and_report'), text: t('one_call_with_zach_each_month_with_a_report_on_your_account') },
        { title: t('email_requests_answered_within_1_business_day'), text: t('a_shared_whatsapp_group_with_you_paul_and_zach') },
        { title: account_executive.price, struck: account_executive.regular_price, text: account_executive.billing },
      ],
    },
  ]
}

const isPayments = (item: Offer) => item.id === 'payments'

/** Whether a business has the payments screens: its kind is offered payments, or it already has a Stripe account. */
export const hasPayments = (vertical: OrganizationVertical, connected: boolean) => connected || offersPayments(vertical)

/** What setting up payments asks of a business now: Stripe's own setup (`open`), a plan that has payments first (`upgrade`), or nothing, for a kind of business that is not offered them. */
export function paymentsSetup(state: { vertical: OrganizationVertical; connected: boolean; entitled: boolean }): 'open' | 'upgrade' | 'none' {
  if (!state.entitled) return hasPayments(state.vertical, false) ? 'upgrade' : 'none'
  return hasPayments(state.vertical, state.connected) ? 'open' : 'none'
}

/** Blawby Payments, while a kind of business that takes payment has not had its charges enabled by Stripe; Stripe's review is not the end of it. */
export function paymentsOffer(vertical: OrganizationVertical, status: StripeConnectStatus | null, locale = 'en'): Offer | null {
  return status === 'ready' ? null : offers(vertical, locale, status).find(isPayments) ?? null
}

/** An offer's introduction, which returns to `from`, the screen under the dashboard it was opened on. */
export const offerPath = (item: Pick<Offer, 'path'>, base: string, from: string) => `${base}/${item.path}?${new URLSearchParams({ from })}`

/** What decides which offer a business is made: what it has on, and what its reader may start. */
export interface OfferState {
  vertical: OrganizationVertical
  /** The plan includes payments. */
  payments_entitled: boolean
  /** Where Stripe has the account (`connectStatus`): `ready` once it has enabled charges. */
  payments_status: StripeConnectStatus | null
  services: Record<'managed_ads' | FlatService, boolean>
  can: { update_billing: boolean; connect_payments: boolean }
}

/** The first offer the business does not have and its reader can take up. Payments is one until Stripe has enabled charges, its review included. */
export function nextOffer(state: OfferState, locale = 'en'): Offer | null {
  return offers(state.vertical, locale, state.payments_status).find(item => item.id === 'payments'
    ? !(state.payments_entitled && state.payments_status === 'ready') && (state.payments_entitled ? state.can.connect_payments : state.can.update_billing)
    : !state.services[item.id] && state.can.update_billing) ?? null
}

/** An offer's card: the whole of it opens the introduction. */
export function offerCard(item: Offer, base: string, from: string): CatalogRow {
  return { id: item.path.slice('billing/'.length), label: item.name, summary: item.line, to: offerPath(item, base, from),
    card_style: 'banner', filled: true, image: item.illustration, image_fit: 'contain', image_size: 64 }
}
