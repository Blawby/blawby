import { z } from 'zod/mini'
import './zod'
import { INSIGHTS_CATEGORY_PAGES, INSIGHTS_COMPARISONS, INSIGHTS_LISTING_FILTERS, INSIGHTS_PAGES } from './insights-pages'
import { dashboardPresentationSchema } from './dashboard-presentation-contract'

/** The Insights documents web, iOS, Android and the MCP tool share. The pages themselves are in insights-pages.ts, their wording in insights.ts. */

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
