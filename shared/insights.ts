import { platformText } from './platform-locales'
import { reviewCategoryLabel } from './review-questions'
import { insightsPage, type InsightsKind, type InsightsKindFilter, type InsightsPageDefinition, type InsightsPageId } from './insights-pages'

/**
 * Insights: Airbnb's Performance pages for every kind of business. Each page is
 * one URL, `/dashboard/:org/insights/<section>/<page>`, and one read: its two
 * or three headline numbers, each one's series over the range, and the list
 * underneath. The page list and its words follow what the business books.
 * Web, iOS and the MCP tool read the same pages.
 */

export * from './insights-pages'

export const insightsKindLabels = (locale = 'en'): Record<InsightsKind, string> => ({
  stay: platformText(locale, 'site.footer.stays'), experience: platformText(locale, 'site.header.experiences'), service: platformText(locale, 'vertical.service.page_kicker'), table: platformText(locale, 'cms.insights_tables'),
})

/**
 * The website clicks Booking conversion counts beside views and bookings under All, by the
 * conversion events that record them, for the verticals whose sites have them (`null`: every site
 * lists a phone). An offering's external link is a click to order at a restaurant and to book
 * anywhere else; a consultation button is a click to book.
 */
export const INSIGHTS_CLICKS = [
  { key: 'clicked_to_book', label_key: 'cms.insights_clicked_to_book', events: ['consultation_cta_click', 'product_order_external_click'], verticals: ['service', 'experience'] },
  { key: 'clicked_to_call', label_key: 'cms.insights_clicked_to_call', events: ['phone_click'], verticals: null },
  { key: 'clicked_to_order', label_key: 'cms.insights_clicked_to_order', events: ['product_order_external_click'], verticals: ['restaurant'] },
] as const satisfies ReadonlyArray<{ key: string; label_key: string; events: readonly string[]; verticals: readonly string[] | null }>
export type InsightsClickEvent = typeof INSIGHTS_CLICKS[number]['events'][number]
export const isInsightsClick = (event: string): event is InsightsClickEvent => INSIGHTS_CLICKS.some(click => (click.events as readonly string[]).includes(event))
/** A click's day count: the dimension day [interaction, event name, '']. */
export const clickKey = (event: string) => JSON.stringify(['interaction', event, ''])

/** The kinds a filter covers for wording: the chosen one, or every kind booked. */
const wordingKinds = (booked: readonly InsightsKind[], kind: InsightsKindFilter) => kind === 'all' ? booked : [kind]
const only = (kinds: readonly InsightsKind[], kind: InsightsKind) => kinds.length > 0 && kinds.every(candidate => candidate === kind)

/** Complete metric phrases follow the booked kind, without deriving grammar from rendered labels. */
export function insightsWording(booked: readonly InsightsKind[], kind: InsightsKindFilter, locale = 'en') {
  const kinds = wordingKinds(booked, kind)
  return {
    returning: only(kinds, 'service') ? platformText(locale, 'cms.insights_returning_clients') : only(kinds, 'table') ? platformText(locale, 'cms.insights_returning_diners') : platformText(locale, 'cms.insights_returning_guests'),
    returning_bookings: only(kinds, 'service') ? platformText(locale, 'cms.insights_bookings_by_returning_clients') : only(kinds, 'table') ? platformText(locale, 'cms.insights_bookings_by_returning_diners') : platformText(locale, 'cms.insights_bookings_by_returning_guests'),
    reviews_empty: only(kinds, 'service') ? platformText(locale, 'cms.insights_once_a_client_reviews_a_visit_in_this_range_the_review_will_appear_here') : only(kinds, 'table') ? platformText(locale, 'cms.insights_once_a_diner_reviews_a_visit_in_this_range_the_review_will_appear_here') : platformText(locale, 'cms.insights_once_a_guest_reviews_a_visit_in_this_range_the_review_will_appear_here'),
    average_value: only(kinds, 'service') ? platformText(locale, 'cms.insights_average_consultation_value') : only(kinds, 'table') ? platformText(locale, 'cms.insights_average_reservation_value') : platformText(locale, 'cms.insights_average_booking_value'),
    income: only(kinds, 'service') ? platformText(locale, 'cms.insights_consultation_income') : only(kinds, 'table') ? platformText(locale, 'cms.insights_reservation_income') : platformText(locale, 'cms.insights_booking_income'),
    page_views: only(kinds, 'stay') ? platformText(locale, 'cms.insights_home_page_views') : only(kinds, 'service') ? platformText(locale, 'cms.insights_practice_area_page_views') : only(kinds, 'experience') ? platformText(locale, 'cms.insights_experience_page_views') : only(kinds, 'table') ? platformText(locale, 'cms.insights_table_page_views') : platformText(locale, 'cms.insights_offering_page_views'),
  }
}

/**
 * What the overview's headline numbers are called at a business that books stays and something else, each naming the kinds it covers.
 * Consultation and Reservation already name theirs.
 */
export function mixedHeadlineLabels(booked: readonly InsightsKind[], locale = 'en') {
  const others = booked.filter(kind => kind !== 'stay')
  const named = only(others, 'service') || only(others, 'table')
  // Each language writes a kind the way it stands beside "bookings": "experience", "Erlebnis-", "d’expériences".
  const label = (key: 'booking_value' | 'bookings' | 'booking_income', kinds: readonly InsightsKind[]) => {
    const text = platformText(locale, `cms.insights_kind_${key}`, {
      value_1: new Intl.ListFormat(locale).format(kinds.map(kind => platformText(locale, `cms.insights_kind_${kind}`))),
    })
    return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1)
  }
  return {
    stay_value: label('booking_value', ['stay']),
    bookings: named ? pageTitle('rates/bookings', others, 'all', locale) : label('bookings', others),
    income: named ? insightsWording(others, 'all', locale).income : label('booking_income', others),
  }
}

/** What one row of a page's offering list is. */
export function offeringsWord(booked: readonly InsightsKind[], kind: InsightsKindFilter, locale = 'en'): string {
  const kinds = wordingKinds(booked, kind)
  return only(kinds, 'stay') ? platformText(locale, 'cms.home') : only(kinds, 'service') ? platformText(locale, 'cms.insights_practice_areas') : only(kinds, 'experience') ? platformText(locale, 'site.header.experiences') : only(kinds, 'table') ? platformText(locale, 'cms.insights_tables') : platformText(locale, 'cms.insights_offerings')
}

export function sectionTitle(section: InsightsPageDefinition['section'], booked: readonly InsightsKind[], kind: InsightsKindFilter, locale = 'en'): string {
  if (section === 'quality') return platformText(locale, 'cms.insights_quality')
  if (section === 'conversion') return platformText(locale, 'cms.insights_conversion')
  if (section === 'marketing') return platformText(locale, 'cms_metadata.today.marketing')
  const kinds = wordingKinds(booked, kind)
  return only(kinds, 'stay') ? platformText(locale, 'cms.insights_occupancy_rates') : only(kinds, 'service') ? platformText(locale, 'cms.insights_consultations_rates') : only(kinds, 'table') ? platformText(locale, 'cms.insights_reservations_rates') : platformText(locale, 'cms.insights_bookings_rates')
}

export function pageTitle(id: InsightsPageId, booked: readonly InsightsKind[], kind: InsightsKindFilter, locale = 'en'): string {
  const kinds = wordingKinds(booked, kind)
  switch (id) {
    case 'quality/overall-rating': return platformText(locale, 'cms.insights_overall_quality')
    case 'rates/occupancy-rate': return platformText(locale, 'cms.insights_occupancy_rate')
    case 'rates/bookings': return only(kinds, 'service') ? platformText(locale, 'vertical.service.page_kicker') : only(kinds, 'table') ? platformText(locale, 'site.header.reservations') : platformText(locale, 'vertical.experience.page_kicker')
    case 'rates/cancellation-rate': return platformText(locale, 'cms.insights_cancellation_rate')
    case 'rates/length-of-stay': return platformText(locale, 'cms.insights_length_of_stay')
    case 'rates/party-size': return platformText(locale, 'site.experience_detail.party_size')
    case 'rates/nightly-rate': return platformText(locale, 'cms.insights_nightly_rate')
    case 'rates/average-value': return platformText(locale, 'cms.insights_average_value')
    case 'rates/income-by-channel': return platformText(locale, 'cms.insights_income_by_channel')
    case 'rates/orders': return platformText(locale, 'cms.insights_orders')
    case 'conversion/booking-conversion': return only(kinds, 'service') ? platformText(locale, 'cms.insights_consultation_conversion') : only(kinds, 'table') ? platformText(locale, 'cms.insights_reservation_conversion') : platformText(locale, 'cms.insights_booking_conversion')
    case 'conversion/lead-time': return only(kinds, 'service') ? platformText(locale, 'cms.insights_consultation_lead_time') : only(kinds, 'table') ? platformText(locale, 'cms.insights_reservation_lead_time') : platformText(locale, 'cms.insights_booking_lead_time')
    case 'conversion/returning': return insightsWording(booked, kind, locale).returning
    case 'conversion/page-views': return platformText(locale, 'cms.insights_page_views')
    case 'conversion/top-pages': return platformText(locale, 'cms.insights_top_pages')
    case 'conversion/sources': return platformText(locale, 'cms.insights_sources')
    case 'marketing/instagram': return 'Instagram'
    case 'marketing/google-ads': return 'Google Ads'
    case 'marketing/meta-ads': return 'Meta Ads'
    case 'marketing/youtube': return 'YouTube'
    default: {
      const page = insightsPage(id)
      if (!page || !('category' in page)) throw new Error(`Unknown Insights page: ${id}`)
      return reviewCategoryLabel(page.category, locale)
    }
  }
}


/** What a page's charts say while its period has nothing in it: what will bring the first number. */
export function emptyChart(page: InsightsPageDefinition, booked: readonly InsightsKind[], kind: InsightsKindFilter, locale = 'en'): string {
  const kinds = wordingKinds(booked, kind)
  const first = page.section === 'quality' ? 'review'
    : page.id === 'rates/occupancy-rate' ? 'night'
      : page.id === 'rates/orders' ? 'order'
        : page.id === 'marketing/instagram' ? 'post'
          : page.id === 'marketing/google-ads' ? 'ad_click'
            : page.id === 'marketing/meta-ads' ? 'meta_ad_impression'
              : page.id === 'marketing/youtube' ? 'video_view'
                : page.id === 'conversion/booking-conversion' || page.filters === 'range' ? 'visit'
                  : only(kinds, 'service') ? 'consultation' : only(kinds, 'table') ? 'reservation' : 'booking'
  return platformText(locale, `cms.insights_empty_until_${first}`, { value_1: pageTitle(page.id, booked, kind, locale) })
}

/** Localize known canonical channel IDs; preserve source/provider names outside that fixed vocabulary. */
export function attributionChannelLabel(channel: string, locale = 'en'): string {
  switch (channel) {
    case 'Organic search': return platformText(locale, 'cms.insights_organic_search')
    case 'Direct': return platformText(locale, 'cms.insights_direct')
    case 'Referral': return platformText(locale, 'cms.insights_referral')
    case 'Other': return platformText(locale, 'site.photos.category_other')
    default: return channel
  }
}
