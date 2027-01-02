import { REVIEW_CATEGORIES, type ReviewSubject } from './review-categories'

/** The Insights pages and the choices they are read by. */

/** What a business books. A menu (dishes) is not booked: its views are under Page views and Top pages, and its paid orders under Orders. */
export const INSIGHTS_KINDS = ['stay', 'experience', 'service', 'table'] as const
export type InsightsKind = typeof INSIGHTS_KINDS[number]
export type InsightsKindFilter = InsightsKind | 'all'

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

export const INSIGHTS_CATEGORY_PAGES = (['lodging', 'restaurant', 'experience', 'legal_consultation'] as const satisfies readonly ReviewSubject[])
  .flatMap(subject => REVIEW_CATEGORIES[subject].map(({ key: category }) => ({ id: `quality/${category}`, category, section: 'quality', kinds: null, filters: 'kind_location' } as const)))

export const INSIGHTS_PAGES = [
  { id: 'quality/overall-rating', section: 'quality', kinds: null, filters: 'kind_location' },
  ...INSIGHTS_CATEGORY_PAGES,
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
  { id: 'marketing/meta-ads', section: 'marketing', kinds: null, filters: 'range' },
  { id: 'marketing/youtube', section: 'marketing', kinds: null, filters: 'range' },
] as const satisfies readonly PageDefinition[]

export type InsightsPageId = typeof INSIGHTS_PAGES[number]['id']
export type InsightsPageDefinition = typeof INSIGHTS_PAGES[number]
/** The pages read from Blawby's own records; the Marketing pages are read from Instagram, Google Ads, Meta Ads and YouTube. */
export type InsightsStoredPageId = Exclude<InsightsPageId, 'marketing/instagram' | 'marketing/google-ads' | 'marketing/meta-ads' | 'marketing/youtube'>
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

export const INSIGHTS_COMPARISONS = ['previous_period', 'last_year', 'none'] as const
export type InsightsComparison = typeof INSIGHTS_COMPARISONS[number]
export const supportsInsightsListingFilters = (page: InsightsPageDefinition) =>
  page.section !== 'marketing' && !('orders' in page) && pageKinds(page, 'all').includes('stay')

export const INSIGHTS_LISTING_FILTERS = ['product_id', 'bedrooms', 'region', 'amenities'] as const
export type InsightsListingFilter = typeof INSIGHTS_LISTING_FILTERS[number]
export const INSIGHTS_QUERY_KEYS = ['kind', 'location_id', 'currency', 'start_date', 'end_date', 'compare', ...INSIGHTS_LISTING_FILTERS] as const
