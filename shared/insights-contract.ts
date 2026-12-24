import { z } from 'zod/mini'
import './zod'
import { REVIEW_CATEGORIES, type ReviewSubject } from './review-categories'
import { dashboardPresentationSchema } from './dashboard-presentation-contract'

/** The Insights read contract web, iOS, Android and the MCP tool share: its pages and the documents they return. Wording lives in insights.ts. */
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

const text = z.string()
const overviewMetric = z.object({ page: z.string(), key: z.string(), label: text, display: text })
const date = z.string().check(z.regex(/^\d{4}-\d{2}-\d{2}$/))

/** GET /api/dashboard/insights: the sections and pages this member opens, in order, titled in the words of what the business books. */
export const insightsIndexSchema = z.object({
  sections: z.array(z.object({
    id: z.enum(['quality', 'rates', 'conversion', 'marketing']),
    title: text,
    pages: z.array(z.object({ id: z.enum(INSIGHTS_PAGES.filter(page => !('category' in page)).map(page => page.id)), title: text })),
    /** Additive because installed renderers decode the original pages against a closed enum. */
    category_pages: z.optional(z.array(z.object({ id: z.enum(INSIGHTS_CATEGORY_PAGES.map(page => page.id)), title: text }))),
  })),
})
export type InsightsIndex = z.infer<typeof insightsIndexSchema>

/** The words around a screen's numbers, in the reader's language; every screen draws these and writes none of its own. */
export const insightsLabelsSchema = z.object({
  performance: text, pages: text, apply: text, cancel: text, reset: text, start_date: text, end_date: text, private_feedback: text, recent_issues: text, opportunities: text,
  last_7_days: text, last_30_days: text, last_365_days: text,
  show_all: text, performance_date_range: text, overview: text, ratings: text, view_recent_issues: text, no_recent_issues_in_this_period: text, all_insights: text,
})
export type InsightsLabels = z.infer<typeof insightsLabelsSchema>

/** Performance's overview uses the same reads and words as its metric pages. */
export const insightsOverviewSchema = z.object({
  index: insightsIndexSchema,
  labels: insightsLabelsSchema,
  /** The Close of the overview's sheet. */
  close_label: text,
  presentation: dashboardPresentationSchema,
  range: z.object({ start_date: date, end_date: date, label: text }),
  summary: z.array(overviewMetric),
  sections: z.array(z.object({ id: text, title: text, metrics: z.array(overviewMetric), rating_counts: z.optional(z.array(z.object({ label: text, count: z.int().check(z.nonnegative()) }))) })),
  /** Reviews below five stars, each with the photo of what was reviewed. */
  recent_issues: z.array(z.object({ id: text, author: text, line: text, image: z.nullable(text), rating: z.number(), rating_label: text, content: z.nullable(text), page: z.string() })),
  opportunities: z.array(z.object({ id: text, title: text, detail: text, path: text, progress: z.optional(z.object({ completed: z.int().check(z.nonnegative()), total: z.int().check(z.positive()), label: text })) })),
})
export type InsightsOverview = z.infer<typeof insightsOverviewSchema>

export const INSIGHTS_COMPARISONS = ['previous_period', 'last_year', 'none'] as const
export type InsightsComparison = typeof INSIGHTS_COMPARISONS[number]
export const supportsInsightsListingFilters = (page: InsightsPageDefinition) =>
  page.section !== 'marketing' && !('orders' in page) && pageKinds(page, 'all').includes('stay')

export const INSIGHTS_LISTING_FILTERS = ['product_id', 'bedrooms', 'region', 'amenities'] as const
export type InsightsListingFilter = typeof INSIGHTS_LISTING_FILTERS[number]
export const INSIGHTS_QUERY_KEYS = ['kind', 'location_id', 'currency', 'start_date', 'end_date', 'compare', ...INSIGHTS_LISTING_FILTERS] as const

const option = z.object({ value: z.string(), label: text })
const chartPoint = z.object({ value: z.nullable(z.number()), display: text })
const rowsList = z.object({
  heading: text,
  columns: z.array(z.object({ label: text })),
  /** On a table of homes or other offerings: what its first column is headed, and its change column when the page compares. */
  rate_label: z.optional(text),
  change_label: z.optional(text),
  rows: z.array(z.object({
    key: z.string(), label: text, cells: z.array(text),
    /** A home's cover photo; null for one without. */
    image_url: z.optional(z.nullable(text)),
    change: z.optional(text),
    /** The first cell as a share of 100, drawn as a ring. */
    share: z.optional(z.nullable(z.number())),
  })),
  empty: text,
})

/**
 * GET /api/dashboard/insights/<section>/<page>: one page as every screen
 * draws it. Every string is composed on the server; a chart's points keep
 * their raw values for drawing.
 */
export const insightsPageSchema = z.object({
  /** Metric pages include navigation from their business snapshot. */
  index: z.nullable(insightsIndexSchema),
  labels: insightsLabelsSchema,
  title: text,
  category_averages: z.optional(z.array(overviewMetric)),
  /** What the numbers cover when it is not every booking, such as "Website bookings". */
  subtitle: z.nullable(text),
  /** The menu note, the provider's note, or why the page cannot be read. */
  note: z.nullable(text),
  /** Where to fix a page that cannot be read; the page then has no numbers. */
  action: z.nullable(z.object({ label: text, to: text })),
  /** A Marketing page's numbers come from its provider: the request that reads them once the page is drawn, which answers with the page and its numbers. */
  values: z.nullable(text),
  filters: z.object({
    /** One chip naming what is shown; it opens each choice the page offers ("kind", "location_id" in the query, "all" for none). */
    offering: z.nullable(z.object({
      label: text,
      choices: z.array(z.object({ param: z.enum(['kind', 'location_id', 'currency']), legend: text, options: z.array(option), selected: z.string() })),
    })),
    compare: z.optional(z.object({ label: text, selected: z.enum(INSIGHTS_COMPARISONS), options: z.array(option) })),
    listings: z.optional(z.array(z.object({
      param: z.enum(INSIGHTS_LISTING_FILTERS), label: text, options: z.array(option), selected: z.array(text),
    }))),
    range: z.object({ today: date, start_date: date, end_date: date, start_label: text, end_label: text }),
  }),
  /** The headline numbers; a chartable one has a chart under its key. */
  metrics: z.array(z.object({ key: z.string(), label: text, display: text, chartable: z.boolean() })),
  series: z.object({
    dates: z.array(z.object({ date, label: text })),
    previous_date_labels: z.optional(z.array(text)),
    current_period_label: z.optional(text),
    period_labels: z.optional(z.tuple([text, text])),
    /** What the charts say while the period has nothing in it. */
    empty: z.optional(text),
    /** Per chartable metric: the y-axis ticks bottom to top, and one point per date, or per week of a longer range (null: nothing to measure then). */
    charts: z.record(z.string(), z.object({
      axis: z.array(z.object({ value: z.number(), label: text })),
      points: z.array(chartPoint),
      previous_points: z.optional(z.array(chartPoint)),
      /** How the number changed from the earlier period, in one sentence. */
      change_sentence: z.optional(text),
    })),
  }),
  list: z.nullable(z.discriminatedUnion('kind', [
    z.extend(rowsList, {
      kind: z.literal('rows'),
      /** Further tables of the same page, such as orders by location under orders by source. */
      also: z._default(z.array(rowsList), []),
    }),
    z.object({
      kind: z.literal('reviews'),
      heading: text,
      read_more: text,
      show_all: text,
      /** The 5-star share of each home the filters keep; none for a home not rated in the period. */
      homes: z.optional(rowsList),
      reviews: z.array(z.object({
        id: z.string(),
        author: text,
        rating: z.int().check(z.gte(1)).check(z.lte(5)),
        /** The stars in words: "4 out of 5 stars". */
        rating_label: text,
        /** Always null: Insights lists published reviews only. Kept because released apps require it. */
        status: z.nullable(text),
        category_rating: z.optional(text),
        image_url: z.optional(z.nullable(text)),
        /** The visit's dates, or the day a review of no booking was written, and what was reviewed: "Dec 8 – 9, 2026 • Pottery class". */
        line: text,
        /** "Atmosphere 3 · Food 5". */
        categories: z.nullable(text),
        title: z.nullable(text),
        content: z.nullable(text),
        private_feedback: z.nullable(text),
      })),
      empty: text,
    }),
  ])),
})
export type InsightsPage = z.infer<typeof insightsPageSchema>
