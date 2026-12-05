import { platformText } from './platform-locales'
import { dashboardPresentationSchema } from './dashboard-presentation'
import { z } from 'zod'

/**
 * Insights: Airbnb's Performance pages for every kind of business. Each page is
 * one URL, `/dashboard/:org/insights/<section>/<page>`, and one read: its two
 * or three headline numbers, each one's series over the range, and the list
 * underneath. The page list and its words follow what the business books.
 * Web, iOS and the MCP tool read the same pages.
 */

/** What a business books. A menu (dishes) is not booked: it appears only under Page views and Top pages. */
export const INSIGHTS_KINDS = ['stay', 'experience', 'service', 'table'] as const
export type InsightsKind = typeof INSIGHTS_KINDS[number]
export type InsightsKindFilter = InsightsKind | 'all'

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

/** Which filters a page reads; the rest are not offered on it. */
type PageFilters = 'kind_location' | 'kind' | 'range'

interface PageDefinition {
  id: string
  section: 'quality' | 'rates' | 'conversion' | 'marketing'
  /** The kinds the page describes. `null`: it is about the business and its website, whatever it books. */
  kinds: readonly InsightsKind[] | null
  filters: PageFilters
  /** Read from the business's orders, not its bookings: shown once it has taken one. */
  orders?: true
}

export const INSIGHTS_PAGES = [
  { id: 'quality/overall-rating', section: 'quality', kinds: null, filters: 'kind_location' },
  { id: 'rates/occupancy-rate', section: 'rates', kinds: ['stay'], filters: 'kind_location' },
  { id: 'rates/bookings', section: 'rates', kinds: ['experience', 'service', 'table'], filters: 'kind_location' },
  { id: 'rates/cancellation-rate', section: 'rates', kinds: INSIGHTS_KINDS, filters: 'kind_location' },
  { id: 'rates/length-of-stay', section: 'rates', kinds: ['stay'], filters: 'kind_location' },
  { id: 'rates/party-size', section: 'rates', kinds: ['experience', 'table'], filters: 'kind_location' },
  { id: 'rates/nightly-rate', section: 'rates', kinds: ['stay'], filters: 'kind_location' },
  { id: 'rates/average-value', section: 'rates', kinds: ['experience', 'service', 'table'], filters: 'kind_location' },
  { id: 'rates/income-by-channel', section: 'rates', kinds: INSIGHTS_KINDS, filters: 'kind_location' },
  { id: 'rates/orders', section: 'rates', kinds: [], filters: 'kind_location', orders: true },
  { id: 'conversion/booking-conversion', section: 'conversion', kinds: INSIGHTS_KINDS, filters: 'kind' },
  { id: 'conversion/lead-time', section: 'conversion', kinds: INSIGHTS_KINDS, filters: 'kind_location' },
  { id: 'conversion/returning', section: 'conversion', kinds: INSIGHTS_KINDS, filters: 'kind_location' },
  { id: 'conversion/page-views', section: 'conversion', kinds: null, filters: 'range' },
  { id: 'conversion/top-pages', section: 'conversion', kinds: null, filters: 'range' },
  { id: 'conversion/sources', section: 'conversion', kinds: null, filters: 'range' },
  { id: 'marketing/instagram', section: 'marketing', kinds: null, filters: 'range' },
  { id: 'marketing/google-ads', section: 'marketing', kinds: null, filters: 'range' },
  { id: 'marketing/youtube', section: 'marketing', kinds: null, filters: 'range' },
] as const satisfies readonly PageDefinition[]

export type InsightsPageId = typeof INSIGHTS_PAGES[number]['id']
export type InsightsPageDefinition = typeof INSIGHTS_PAGES[number]
/** The pages read from Blawby's own records; the Marketing pages are read from Instagram, Google Ads and YouTube. */
export type InsightsStoredPageId = Exclude<InsightsPageId, 'marketing/instagram' | 'marketing/google-ads' | 'marketing/youtube'>
export const INSIGHTS_STORED_PAGE_IDS = INSIGHTS_PAGES.filter(page => page.section !== 'marketing').map(page => page.id) as InsightsStoredPageId[]

export function insightsPage(id: string): InsightsPageDefinition | null {
  return INSIGHTS_PAGES.find(page => page.id === id) ?? null
}

/** The kinds a page reads under a filter: the chosen one, or under All every kind it describes. */
export function pageKinds(page: InsightsPageDefinition, kind: InsightsKindFilter): readonly InsightsKind[] {
  const kinds = page.kinds ?? INSIGHTS_KINDS
  return kind === 'all' ? kinds : kinds.filter(candidate => candidate === kind)
}

/**
 * Whether a page belongs to a business booking `booked`: a page about one kind
 * (occupancy is homes') is listed whenever the business books that kind, and
 * reads that kind alone. A business that books nothing has only its reviews,
 * its website and its marketing.
 */
export function pageShown(page: InsightsPageDefinition, booked: readonly InsightsKind[], takesOrders: boolean): boolean {
  if ('orders' in page) return takesOrders
  if (page.kinds === null) return true
  const kinds: readonly InsightsKind[] = page.kinds
  return booked.some(candidate => kinds.includes(candidate))
}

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

/** What one row of a page's offering list is. */
export function offeringsWord(booked: readonly InsightsKind[], kind: InsightsKindFilter, locale = 'en'): string {
  const kinds = wordingKinds(booked, kind)
  return only(kinds, 'stay') ? platformText(locale, 'cms.homes') : only(kinds, 'service') ? platformText(locale, 'cms.insights_practice_areas') : only(kinds, 'experience') ? platformText(locale, 'site.header.experiences') : only(kinds, 'table') ? platformText(locale, 'cms.insights_tables') : platformText(locale, 'cms.insights_offerings')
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
    case 'quality/overall-rating': return platformText(locale, 'cms.overall_rating')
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
    case 'marketing/youtube': return 'YouTube'
  }
}

const text = z.string()
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

/** GET /api/dashboard/insights: the sections and pages this member opens, in order, titled in the words of what the business books. */
export const insightsIndexSchema = z.object({
  sections: z.array(z.object({
    id: z.enum(['quality', 'rates', 'conversion', 'marketing']),
    title: text,
    pages: z.array(z.object({ id: z.enum(INSIGHTS_PAGES.map(page => page.id) as [InsightsPageId, ...InsightsPageId[]]), title: text })),
  })),
})
export type InsightsIndex = z.infer<typeof insightsIndexSchema>

const overviewMetric = z.object({ page: z.string(), key: z.string(), label: text, display: text })
/** Performance's overview uses the same reads and words as its metric pages. */
export const insightsOverviewSchema = z.object({
  index: insightsIndexSchema,
  presentation: dashboardPresentationSchema,
  range: z.object({ start_date: date, end_date: date, label: text }),
  summary: z.array(overviewMetric),
  sections: z.array(z.object({ id: text, title: text, metrics: z.array(overviewMetric), rating_counts: z.array(z.object({ label: text, count: z.number().int().nonnegative() })).optional() })),
  recent_issues: z.array(z.object({ id: text, author: text, line: text, rating: z.number(), content: text.nullable() })),
  opportunities: z.array(z.object({ id: text, title: text, detail: text, path: text, progress: z.object({ completed: z.number().int().nonnegative(), total: z.number().int().positive(), label: text }).optional() })),
})
export type InsightsOverview = z.infer<typeof insightsOverviewSchema>

const option = z.object({ value: z.string(), label: text })
const rowsList = z.object({
  heading: text,
  columns: z.array(z.object({ label: text })),
  rows: z.array(z.object({ key: z.string(), label: text, cells: z.array(text) })),
  empty: text,
})

/**
 * GET /api/dashboard/insights/<section>/<page>: one page as every screen
 * draws it. Every string is composed on the server; a chart's points keep
 * their raw values for drawing.
 */
export const insightsPageSchema = z.object({
  /** Stored metric pages include navigation from their business snapshot. Provider pages return to Performance. */
  index: insightsIndexSchema.nullable(),
  title: text,
  /** What the numbers cover when it is not every booking, such as "Website bookings". */
  subtitle: text.nullable(),
  /** The menu note, the provider's note, or why the page cannot be read. */
  note: text.nullable(),
  /** Where to fix a page that cannot be read; the page then has no numbers. */
  action: z.object({ label: text, to: text }).nullable(),
  filters: z.object({
    /** One chip naming what is shown; it opens each choice the page offers ("kind", "location_id" in the query, "all" for none). */
    offering: z.object({
      label: text,
      choices: z.array(z.object({ param: z.enum(['kind', 'location_id', 'currency']), legend: text, options: z.array(option), selected: z.string() })),
    }).nullable(),
    range: z.object({ start_date: date, end_date: date, start_label: text, end_label: text }),
  }),
  /** The headline numbers; a chartable one has a chart under its key. */
  metrics: z.array(z.object({ key: z.string(), label: text, display: text, chartable: z.boolean() })),
  series: z.object({
    dates: z.array(z.object({ date, label: text })),
    /** Per chartable metric: the y-axis ticks bottom to top, and one point per date (null: nothing to measure that day). */
    charts: z.record(z.string(), z.object({
      axis: z.array(z.object({ value: z.number(), label: text })),
      points: z.array(z.object({ value: z.number().nullable(), display: text })),
    })),
  }),
  list: z.discriminatedUnion('kind', [
    rowsList.extend({
      kind: z.literal('rows'),
      /** Further tables of the same page, such as orders by location under orders by source. */
      also: z.array(rowsList).default([]),
    }),
    z.object({
      kind: z.literal('reviews'),
      reviews: z.array(z.object({
        id: z.string(),
        author: text,
        rating: z.number().int().min(1).max(5),
        /** "Awaiting review", "Not published", "Private"; none once published. */
        status: text.nullable(),
        /** What was reviewed and the day it was written: "Pottery class · Nov 3, 2026". */
        line: text,
        /** "Atmosphere 3 · Food 5". */
        categories: text.nullable(),
        title: text.nullable(),
        content: text.nullable(),
        private_feedback: text.nullable(),
      })),
      empty: text,
    }),
  ]).nullable(),
})
export type InsightsPage = z.infer<typeof insightsPageSchema>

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
