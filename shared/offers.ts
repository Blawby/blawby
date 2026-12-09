import { memoize } from './memoize'
import { platformText } from '~/shared/platform-locales'
import { BUSINESS_PLAN_ID, GROWTH_PLAN_ID, PAID_PLAN_PRICES, services, type NewSalePlanId } from './billing-model'
import { formatMinorAmount } from './prices'
import type { CatalogRow } from './catalog-screen'

/**
 * What Blawby offers a business that does not have it yet: a plan
 * capability, or one of Chris and Julia's services. Each is described once —
 * its illustration, headline, one line and how it works — and every surface
 * that offers something (Menu, Today, a locked leaf, Plan and billing) reads
 * it from here. Before this, Insights, booking settings and the upgrade page
 * each wrote their own.
 *
 * The order is the order of offering: the first capability the plan lacks is
 * the one Menu and Today show.
 */
export type OfferId = 'calendar_sync' | 'airbnb_sync' | 'google_ads' | 'payments' | 'custom_domain' | 'managed_ads' | 'strategy'

export interface OfferStep { icon: string; symbol: string; title: string; text: string }

export interface Offer {
  id: OfferId
  /** The plan capability the offer unlocks, or the service it starts. */
  unlock: { entitlement: string; plan: NewSalePlanId } | { service: keyof ReturnType<typeof services> }
  name: string
  headline: string
  line: string
  illustration: string
  steps: readonly OfferStep[]
  /** The leaf the offer leads to once it is on. */
  path: string
}

const ILLUSTRATIONS = '/images/offers'

export const offers = memoize((locale: string = 'en'): readonly Offer[] => ([
  {
    id: 'calendar_sync', unlock: { entitlement: 'calendar_sync', plan: BUSINESS_PLAN_ID },
    name: platformText(locale, 'cms.google_calendar_sync'), headline: platformText(locale, 'cms_metadata.registry.never_get_double_booked_da4f4b'),
    line: platformText(locale, 'cms_metadata.registry.busy_on_your_calendar_booked_out_on_your_website_new_bookings_show_8f7f77'),
    illustration: '/images/empty-states/calendar.webp', path: 'integrations/google-calendar',
    steps: [
      { icon: 'i-lucide-calendar', symbol: 'calendar', title: platformText(locale, 'cms_metadata.registry.connect_your_calendar_9bcb1c'), text: platformText(locale, 'cms_metadata.registry.each_team_member_connects_google_once_only_busy_times_are_read_never_1ce678') },
      { icon: 'i-lucide-circle-check', symbol: 'checkmark.circle', title: platformText(locale, 'cms_metadata.registry.busy_means_booked_out_548586'), text: platformText(locale, 'cms_metadata.registry.clients_only_see_times_when_the_right_person_is_actually_free_697085') },
      { icon: 'i-lucide-refresh-cw', symbol: 'arrow.clockwise', title: platformText(locale, 'cms_metadata.registry.bookings_land_on_your_calendar_df9df3'), text: platformText(locale, 'cms_metadata.registry.every_new_booking_appears_in_google_move_it_there_and_it_moves_ae5f5b') },
    ],
  },
  {
    id: 'airbnb_sync', unlock: { entitlement: 'channel_sync', plan: BUSINESS_PLAN_ID },
    name: platformText(locale, 'cms.airbnb_sync'), headline: platformText(locale, 'cms_metadata.registry.your_airbnb_homes_one_calendar_2b1d76'),
    line: platformText(locale, 'cms_metadata.registry.reservations_nightly_rates_and_open_dates_stay_in_step_with_airbnb_so_bac14f'),
    illustration: '/images/empty-states/homes.webp', path: 'integrations/airbnb',
    steps: [
      { icon: 'i-lucide-link', symbol: 'link', title: platformText(locale, 'cms_metadata.registry.connect_your_airbnb_account_ef2a2a'), text: platformText(locale, 'cms_metadata.registry.choose_the_listings_to_sync_their_photos_descriptions_and_house_rules_come_54b89c') },
      { icon: 'i-lucide-calendar-days', symbol: 'calendar', title: platformText(locale, 'cms_metadata.registry.one_calendar_for_every_channel_416114'), text: platformText(locale, 'cms_metadata.registry.a_night_booked_on_airbnb_is_closed_on_your_website_and_the_7d6b89') },
      { icon: 'i-lucide-message-circle', symbol: 'bubble.left', title: platformText(locale, 'cms_metadata.registry.guest_messages_in_one_inbox_454405'), text: platformText(locale, 'cms_metadata.registry.airbnb_guests_write_to_you_here_beside_the_guests_who_booked_direct_c9865d') },
    ],
  },
  {
    id: 'google_ads', unlock: { entitlement: 'google_ads_management', plan: BUSINESS_PLAN_ID },
    name: platformText(locale, 'cms_metadata.registry.google_ads_campaigns_d20a63'), headline: platformText(locale, 'cms_metadata.registry.run_google_ads_from_your_dashboard_7b19f8'),
    line: platformText(locale, 'cms_metadata.registry.create_search_campaigns_change_budgets_and_see_the_bookings_they_bring_in_6b3120'),
    illustration: `${ILLUSTRATIONS}/megaphone.webp`, path: 'integrations/google-ads',
    steps: [
      { icon: 'i-lucide-link', symbol: 'link', title: platformText(locale, 'cms_metadata.registry.connect_google_ads_17d1a8'), text: platformText(locale, 'cms_metadata.registry.link_the_account_you_advertise_from_ad_spend_stays_billed_by_google_65f6ab') },
      { icon: 'i-lucide-megaphone', symbol: 'megaphone', title: platformText(locale, 'cms_metadata.registry.create_campaigns_here_or_in_chatgpt_5549a4'), text: platformText(locale, 'cms_metadata.registry.search_campaigns_status_and_daily_budgets_without_opening_google_ads_0b375b') },
      { icon: 'i-lucide-chart-no-axes-column', symbol: 'chart.bar', title: platformText(locale, 'cms_metadata.registry.see_what_they_bring_in_1388f7'), text: platformText(locale, 'cms_metadata.registry.spend_clicks_and_the_bookings_that_followed_in_insights_b841c1') },
    ],
  },
  {
    id: 'payments', unlock: { entitlement: 'payments', plan: BUSINESS_PLAN_ID },
    name: platformText(locale, 'cms_metadata.registry.online_payments_919753'), headline: platformText(locale, 'cms_metadata.registry.get_paid_when_clients_book_b00949'),
    line: platformText(locale, 'cms_metadata.registry.guests_pay_on_your_website_when_they_book_stays_bookings_and_one_111646'),
    illustration: '/images/empty-states/payments.webp', path: 'billing/payments',
    steps: [
      { icon: 'i-lucide-landmark', symbol: 'building.columns', title: platformText(locale, 'cms_metadata.registry.set_up_your_stripe_account_4beb04'), text: platformText(locale, 'cms_metadata.registry.payouts_go_to_your_bank_stripe_verifies_the_business_once_da3d94') },
      { icon: 'i-lucide-credit-card', symbol: 'creditcard', title: platformText(locale, 'cms_metadata.registry.guests_pay_as_they_book_b3078b'), text: platformText(locale, 'cms_metadata.registry.cards_wallets_and_local_methods_with_a_receipt_they_can_find_again_00e15f') },
      { icon: 'i-lucide-receipt', symbol: 'receipt', title: platformText(locale, 'cms_metadata.registry.refunds_and_payouts_in_one_place_73e1ed'), text: platformText(locale, 'cms_metadata.registry.earnings_shows_every_payment_refund_dispute_and_payout_8301c7') },
    ],
  },
  {
    id: 'custom_domain', unlock: { entitlement: 'custom_domains', plan: GROWTH_PLAN_ID },
    name: platformText(locale, 'cms_metadata.registry.your_own_domain_27457c'), headline: platformText(locale, 'cms_metadata.registry.your_website_at_your_own_address_335504'),
    line: platformText(locale, 'cms_metadata.registry.connect_a_domain_you_own_visitors_and_search_engines_see_your_name_19e89f'),
    illustration: `${ILLUSTRATIONS}/pen.webp`, path: 'website/domains',
    steps: [
      { icon: 'i-lucide-globe', symbol: 'globe', title: platformText(locale, 'cms_metadata.registry.name_the_domain_you_own_cd7ca1'), text: platformText(locale, 'cms_metadata.registry.any_registrar_works_b120aa') },
      { icon: 'i-lucide-list-checks', symbol: 'checklist', title: platformText(locale, 'cms_metadata.registry.add_two_dns_records_5e63e9'), text: platformText(locale, 'cms_metadata.registry.we_show_exactly_what_to_paste_and_check_them_for_you_637c4a') },
      { icon: 'i-lucide-shield-check', symbol: 'checkmark.shield', title: platformText(locale, 'cms_metadata.registry.secure_and_live_c7b50d'), text: platformText(locale, 'cms_metadata.registry.the_certificate_is_issued_automatically_and_the_old_address_keeps_working_81612d') },
    ],
  },
  {
    id: 'managed_ads', unlock: { service: 'managed_ads' },
    name: services(locale).managed_ads.name, headline: platformText(locale, 'cms_metadata.registry.get_more_from_this_budget_75c301'),
    line: platformText(locale, 'cms_metadata.registry.chris_hand_manages_your_campaigns_budgets_creative_direction_and_conversion_rate_and_72a98c'),
    illustration: `${ILLUSTRATIONS}/managed-ads.webp`, path: 'billing/managed-ads',
    steps: [
      { icon: 'i-lucide-link', symbol: 'link', title: platformText(locale, 'cms_metadata.registry.connect_google_ads_17d1a8'), text: platformText(locale, 'cms_metadata.registry.chris_works_in_the_account_you_already_advertise_from_6f9920') },
      { icon: 'i-lucide-sliders-horizontal', symbol: 'slider.horizontal.3', title: platformText(locale, 'cms_metadata.registry.budgets_creative_and_conversion_rate_635aa7'), text: platformText(locale, 'cms_metadata.registry.hand_managed_against_your_real_results_with_a_weekly_meeting_08a239') },
      { icon: 'i-lucide-receipt', symbol: 'receipt', title: platformText(locale, 'cms_metadata.registry.billed_with_your_plan_bfca70'), text: platformText(locale, 'cms_metadata.registry.value_1_value_2_value_3_849c8c', { value_1: services(locale).managed_ads.price, value_2: services(locale).managed_ads.billing.charAt(0).toLowerCase(), value_3: services(locale).managed_ads.billing.slice(1) }) },
    ],
  },
  {
    id: 'strategy', unlock: { service: 'strategy' },
    name: services(locale).strategy.name, headline: platformText(locale, 'cms_metadata.registry.rank_for_what_your_clients_search_d1eefa'),
    line: platformText(locale, 'cms_metadata.registry.julia_leads_your_seo_strategy_hand_writes_posts_built_to_rank_and_de3609'),
    illustration: `${ILLUSTRATIONS}/seo-strategy.webp`, path: 'billing/strategy',
    steps: [
      { icon: 'i-lucide-search', symbol: 'magnifyingglass', title: platformText(locale, 'cms_metadata.registry.a_strategy_for_your_market_192acf'), text: platformText(locale, 'cms_metadata.registry.julia_maps_what_your_clients_search_for_and_where_you_can_win_580116') },
      { icon: 'i-lucide-pen-line', symbol: 'pencil.line', title: platformText(locale, 'cms_metadata.registry.articles_written_to_rank_4bf3ff'), text: platformText(locale, 'cms_metadata.registry.hand_written_blog_posts_published_on_your_site_5cb910') },
      { icon: 'i-lucide-messages-square', symbol: 'bubble.left.and.bubble.right', title: platformText(locale, 'cms_metadata.registry.weekly_and_on_chat_12e134'), text: services(locale).strategy.billing },
    ],
  },
]), { getKey: (locale: string = 'en') => locale })

export function offer(id: OfferId, locale = 'en'): Offer {
  const found = offers(locale).find(item => item.id === id)
  if (!found) throw new Error(`Unknown offer ${id}`)
  return found
}

/** The plan capabilities a plan lacks, in the order they are offered. */
export function planOffers(entitlements: Record<string, unknown>, locale = 'en'): Offer[] {
  return offers(locale).filter(item => 'entitlement' in item.unlock && entitlements[item.unlock.entitlement] !== true)
}

export const offerPlanName = (plan: string) => plan.charAt(0).toUpperCase() + plan.slice(1)

export function offerSummary(item: Offer, locale = 'en'): string {
  return 'plan' in item.unlock ? platformText(locale, 'cms_metadata.registry.value_1_comes_with_value_2_309f97', { value_1: item.name, value_2: offerPlanName(item.unlock.plan) }) : item.line
}

export function planUpgradeDestination(base: string, plan: NewSalePlanId): string {
  return `${base}/billing/upgrade?plan=${plan}`
}

export function offerDestination(item: Offer, base: string): string {
  return 'plan' in item.unlock ? planUpgradeDestination(base, item.unlock.plan) : `${base}/${item.path}`
}

export const offerDialogTitle = (item: Offer, locale = 'en') => platformText(locale, 'cms.how_value_1_works', { value_1: item.name })

export function offerActionLabel(item: Offer, locale = 'en') {
  return 'plan' in item.unlock ? platformText(locale, 'cms.upgrade_to_value_1', { value_1: offerPlanName(item.unlock.plan) })
    : platformText(locale, 'cms.see_value_1', { value_1: item.name.toLocaleLowerCase(locale) })
}

/** An offer as a dashboard card: what it is, what you get in its dialog, and the step that unlocks it. */
export function offerRow(item: Offer, locale: string, to: string): CatalogRow {
  return {
    id: item.id, label: item.headline, summary: offerSummary(item, locale), card_style: 'offer', image: item.illustration, image_fit: 'contain', image_size: 80,
    dialog: {
      title: offerDialogTitle(item, locale), steps: item.steps.map(step => ({ label: step.title, detail: step.text, icon: step.icon, symbol: step.symbol })),
      action: { label: offerActionLabel(item, locale), to, native: 'billing' }, price_line: offerPriceLine(item, locale),
    },
  }
}

export function offerPriceLine(item: Offer, locale = 'en') {
  const unlock = item.unlock
  if ('plan' in unlock) {
    const monthly = formatMinorAmount(PAID_PLAN_PRICES[unlock.plan].monthly, 'USD', locale, 0)
    return platformText(locale, 'cms.value_1_is_value_2_per_month_change_or_cancel_from_plan_and_billing', { value_1: offerPlanName(unlock.plan), value_2: monthly })
  }
  return `${services(locale)[unlock.service].price}. ${services(locale)[unlock.service].billing}`
}
