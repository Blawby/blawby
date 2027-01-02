import { stayNightClosedSql, staySegmentShares, staySegmentsFrom, staySegmentsSql } from '~/server/domain/stays'
import { attributionChannelLabel } from '~/shared/insights'
import { platformText } from '~/shared/platform-locales'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { HTTPError } from 'nitro'
import { executeBatch, presentProductSql, type BatchQuery, type DbClient } from '~/server/db'
import type { CloudflareEnv } from '~/server/utils/auth'
import type { MemberPane } from '~/server/utils/dashboard-context'
import { prepareOrganizationPlan } from '~/server/utils/billing-access'
import { getPlanEntitlements } from '~/server/utils/billing-entitlements'
import type { InsightsIndex, InsightsLabels, InsightsOverview, InsightsPage } from '~/shared/insights-contract'
import { INSIGHTS_COMPARISONS, INSIGHTS_LISTING_FILTERS, INSIGHTS_QUERY_KEYS, supportsInsightsListingFilters, type InsightsComparison, type InsightsListingFilter } from '~/shared/insights-pages'
import { firstName } from '~/server/domain/guest-threads/presentation'
import { unnamedReviewerKey } from '~/utils/vertical-copy'
import { isStayAmenity, stayAmenities } from '~/shared/stay-listing'
import { lastYear, lastYearBoundary } from '~/shared/calendar-date'
import { localDateBounds, parseAnalyticsRange } from '~/server/utils/analytics-calendar'
import { assignedGuestThreadScope, BATCH_VIEWER, roleAllows } from '~/server/utils/member-access'
import { loadInstagramInsights } from '~/server/utils/instagram-insights'
import { loadGoogleAdsInsights } from '~/server/utils/google-ads-insights'
import { loadMetaAdsInsights } from '~/server/utils/meta-ads'
import { channelReport, youtubeAccess } from '~/server/utils/youtube'
import { bookingDay } from '~/server/domain/requests'
import { cfImageVariant } from '~/utils/cf-image'
import { mediaStillUrl } from '~/shared/media-placement-contract'
import { groupMediaPlacements, mediaPlacementsJsonSql, productCoverPlacementIdSql } from '~/server/utils/media-asset-manager'
import { setupQueries, setupViews } from '~/server/domain/opportunities'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { conversionSnapshotAttribution, type ConversionOriginSnapshot } from '~/server/utils/organization-conversions'
import { attributionChannel, ATTRIBUTION_CHANNELS } from '~/utils/analytics-attribution'
import { addLocalDays, formatCalendarDate, formatCalendarRange, localDateAt } from '~/utils/timezone'
import { paymentMoney } from '~/shared/payment-display'
import { reviewCategoryLabel, type ReviewCategory } from '~/shared/review-questions'
import {
  INSIGHTS_CATEGORY_PAGES, INSIGHTS_CLICKS, INSIGHTS_KINDS, insightsKindLabels, INSIGHTS_PAGES, emptyChart, clickKey, insightsWording, mixedHeadlineLabels, insightsPage, offeringsWord, pageKinds, pageShown, pageTitle, sectionTitle,
  type InsightsKind, type InsightsKindFilter, type InsightsPageDefinition, type InsightsStoredPageId,
} from '~/shared/insights'

/**
 * The Insights pages, read from the stored records each number is about:
 * reviews, bookings, nights, payments, and the day counts the visit write keeps
 * (server/utils/pageview-tracking.ts). Every page is one D1 batch of
 * independent statements; nothing is summarized ahead of time. Marketing pages
 * are read from Instagram and Google Ads as they open. Every string a screen
 * draws is composed here.
 */

export interface InsightsReader {
  organizationId: string
  locale: string
  /** The dashboard's address for the business, for the links a page offers. */
  slug: string
  timezone: string
  defaultCurrency: string
  userId: string
  /** Reads every page; otherwise only Quality, for the visits this member looks after. */
  analytics: boolean
}

/** Who may read which pages, by the role's own permissions. A role with neither reads nothing. */
export async function insightsReader(organization: { id: string; slug: string; role: string; timezone: string; default_currency: string }, userId: string, locale = 'en'): Promise<InsightsReader> {
  const analytics = await roleAllows({ organizationId: organization.id, role: organization.role, permissions: { analytics: ['read'] } })
  if (!analytics && !await roleAllows({ organizationId: organization.id, role: organization.role, permissions: { operations: ['assigned'] } })) {
    throw new HTTPError({ statusCode: 403, message: 'Access denied', data: { code: 'FORBIDDEN', field: 'permissions' } })
  }
  return { organizationId: organization.id, slug: organization.slug, timezone: organization.timezone, defaultCurrency: organization.default_currency, userId, analytics, locale }
}

type Row = Record<string, unknown>
const rowsOf = (result: { results?: unknown[] } | undefined) => (result?.results ?? []) as Row[]
const text = (value: unknown) => typeof value === 'string' ? value : null
const num = (value: unknown) => Number(value ?? 0)

/** What the business books (its homes, and the offerings it takes bookings for), whether it has a menu, and its locations: one statement. */
type InsightsScope = { sql: string; params: unknown[] }
const organizationScope = (organizationId: string): InsightsScope => ({ sql: '?', params: [organizationId] })
const assignedReviewScope = (scope: InsightsScope): InsightsScope => ({
  sql: `EXISTS (SELECT 1 FROM bookings visit JOIN conversations q ON q.organization_id = visit.organization_id AND q.booking_id = visit.id AND q.kind = 'booking'
    WHERE visit.organization_id = r.organization_id AND visit.id = r.booking_id AND ${scope.sql})`, params: scope.params,
})
const businessQuery = (organization: InsightsScope, listings = false): BatchQuery => ({
  query: `SELECT o.vertical,
    (SELECT json_group_array(kind) FROM (SELECT DISTINCT p.kind FROM products p WHERE p.organization_id = o.id AND (
      (p.kind = 'stay' AND EXISTS (SELECT 1 FROM product_stay_configs s WHERE s.organization_id = p.organization_id AND s.product_id = p.id))
      OR (p.kind IN ('experience', 'service', 'table') AND EXISTS (SELECT 1 FROM product_booking_configs c WHERE c.organization_id = p.organization_id AND c.product_id = p.id))))) AS kinds,
    EXISTS (SELECT 1 FROM products WHERE organization_id = o.id AND kind = 'dish') AS has_menu,
    EXISTS (SELECT 1 FROM orders WHERE organization_id = o.id) AS takes_orders,
    (SELECT json_group_array(json_object('id', id, 'title', title)) FROM business_locations WHERE organization_id = o.id) AS locations
    ${listings ? `, CASE WHEN o.vertical = 'lodging' THEN (
      SELECT json_group_array(json_object('id', p.id, 'name', p.name, 'bedrooms', ${listingBedrooms}, 'region', ${listingRegion},
        'amenities', json((SELECT json_group_array(code) FROM (${listingAmenities}))), 'unit_id', c.unit_id, 'location_id', c.location_id, 'active', p.active,
        'image_url', (SELECT CASE ma.kind WHEN 'video' THEN ma.thumbnail_url ELSE ma.public_url END FROM media_placements mp
          JOIN media_assets ma ON ma.organization_id = mp.organization_id AND ma.id = mp.asset_id
          WHERE mp.id = ${productCoverPlacementIdSql('c.organization_id', 'c.product_id')})))
      FROM product_stay_configs c JOIN products p ON p.organization_id = c.organization_id AND p.id = c.product_id
      ${listingLocations} WHERE c.organization_id = o.id AND p.kind = 'stay'
    ) END AS homes` : ''}
    FROM organization o WHERE o.id = ${organization.sql}`,
  params: organization.params
})
type ListingHome = { id: string; name: string; bedrooms: string | null; region: string | null; amenities: string[]; unit_id: string | null; location_id: string | null; active: number; image_url: string | null }
interface Business { homes?: ListingHome[]; vertical?: string; booked: InsightsKind[]; hasMenu: boolean; takesOrders: boolean; locations: Array<{ id: string; title: string }> }
function business(row: Row | undefined): Business {
  if (!row) throw new HTTPError({ statusCode: 404, message: 'Organization not found', data: { code: 'ORGANIZATION_NOT_FOUND', field: 'org' } })
  const kinds = new Set(JSON.parse(String(row.kinds)) as string[])
  const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
  return {
    homes: typeof row.homes === 'string' ? JSON.parse(row.homes) as ListingHome[] : undefined,
    vertical: text(row.vertical) ?? undefined,
    booked: INSIGHTS_KINDS.filter(kind => kinds.has(kind)),
    hasMenu: num(row.has_menu) === 1,
    takesOrders: num(row.takes_orders) === 1,
    locations: (JSON.parse(String(row.locations)) as Array<{ id: string; title: string }>).sort((a, b) => order(a.title, b.title) || order(a.id, b.id)),
  }
}
/** The kinds a page is about, of those the business books: a page is titled in their words. */
const covered = (page: InsightsPageDefinition, booked: readonly InsightsKind[]) => booked.filter(kind => !page.kinds || (page.kinds as readonly string[]).includes(kind))

/** The business's sections and pages, as the list beside a page shows them. */
export function prepareInsightsIndex(organization: InsightsScope = { sql: BATCH_VIEWER.organization, params: [] }, includeCategories = false) {
  return {
    queries: [businessQuery(organization), ...(includeCategories ? [reviewCategoryQuery(organization)] : [])],
    read(reader: InsightsReader, results: D1Result[]): InsightsIndex {
      return insightsIndex(reader, business(rowsOf(results[0])[0]), includeCategories ? rowsOf(results[1]) : [])
    }
  }
}

function insightsIndex(reader: InsightsReader, { booked, takesOrders, vertical }: Business, categoryRows: Row[]): InsightsIndex {
  const categories = new Set(categoryRows.map(row => row.category))
  const categoryPages = INSIGHTS_CATEGORY_PAGES.filter(page => categories.has(page.category))
    .map(page => ({ id: page.id, title: reviewCategoryLabel(page.category, reader.locale) }))
  const pages = INSIGHTS_PAGES.filter(page => !('category' in page)
    && (vertical !== 'agency' || page.id === 'conversion/page-views' || page.id === 'conversion/top-pages')
    && (reader.analytics || page.id === 'quality/overall-rating') && pageShown(page, booked, takesOrders))
  return {
    sections: [...new Set(pages.map(page => page.section))].map(section => ({
      id: section,
      ...(section === 'quality' && categoryPages.length ? { category_pages: categoryPages } : {}),
      title: sectionTitle(section, booked, 'all', reader.locale),
      pages: pages.filter(page => page.section === section).map(page => ({ id: page.id, title: pageTitle(page.id, covered(page, booked), 'all', reader.locale) })),
    })),
  }
}

export type InsightsQuery = Partial<Record<typeof INSIGHTS_QUERY_KEYS[number], string>>

/** Auth, membership, opportunities and every overview card can share the caller's D1 batch. */
type InsightsAccess = { organization: InsightsScope; analyticsOrganization: InsightsScope; opportunitiesOrganization: InsightsScope; reviewScope: InsightsScope | null }
function dashboardInsightsAccess(): InsightsAccess {
  const analytics = roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ analytics: ['read'] }))
  const suggestions = roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ task: ['assign'] }))
  const assigned = assignedReviewScope(assignedGuestThreadScope('q', { column: BATCH_VIEWER.user }))
  return {
    organization: { sql: BATCH_VIEWER.organization, params: [] },
    analyticsOrganization: { sql: `CASE WHEN ${analytics} THEN ${BATCH_VIEWER.organization} END`, params: [] },
    opportunitiesOrganization: { sql: `CASE WHEN ${suggestions} THEN ${BATCH_VIEWER.organization} END`, params: [] },
    reviewScope: { sql: `(${analytics} OR ${assigned.sql})`, params: assigned.params },
  }
}

export function prepareInsightsOverview(db: DbClient, requestedDays: string | undefined, access?: InsightsAccess) {
  const length = requestedDays ?? '7'
  if (!['7', '30', '365'].includes(length)) throw new HTTPError({ statusCode: 400, message: 'days must be 7, 30 or 365', data: { code: 'INVALID_FILTER', field: 'days' } })
  const scope = access ?? dashboardInsightsAccess()
  const now = new Date()
  // UTC bounds cover every possible tenant day. Decoders narrow the returned
  // rows to the saved IANA timezone from this very batch, including DST.
  const utc = localDateAt(now, 'UTC')
  const queryRange = parseAnalyticsRange({ startDate: addLocalDays(utc, 1 - Number(length)), endDate: utc, timeZone: 'UTC', now })
  const broadRange = { ...queryRange, startDate: addLocalDays(queryRange.startDate, -1), endDate: addLocalDays(utc, 1), previousStartDate: addLocalDays(queryRange.previousStartDate, -1), previousEndDate: addLocalDays(queryRange.previousEndDate, 1) }
  const setup = setupQueries(scope.opportunitiesOrganization, { now })
  let resolvedReader: InsightsReader | undefined
  const queries = [businessQuery(scope.organization), ...setup, reviewCategoryQuery(scope.organization)]
  const positions = new Map<string, number>()
  const window = { from: localDateBounds(broadRange.startDate, 'UTC').start, until: localDateBounds(broadRange.endDate, 'UTC').end }
  const plans = INSIGHTS_PAGES.filter(page => page.section !== 'marketing'
    && !('category' in page) && !['conversion/top-pages', 'conversion/sources', 'rates/income-by-channel', 'rates/orders'].includes(page.id)).map(definition => {
      const context: PageContext = {
        db,
        get reader() { if (!resolvedReader) throw new Error('Insights must resolve its authorized reader before decoding'); return resolvedReader },
        organization: definition.section === 'quality' ? scope.organization : scope.analyticsOrganization, reviewScope: scope.reviewScope,
        definition, kind: 'all', locationId: null, currency: null, dates: queryRange.dates, range: broadRange,
        window, business: { booked: [], hasMenu: false, takesOrders: false, locations: [] }
      }
      const plan = pageReadPlan(context, true)
      const indices = plan.queries.map(query => {
        const key = JSON.stringify([query.query, query.params ?? []])
        const existing = positions.get(key)
        if (existing !== undefined) return existing
        const index = queries.push(query) - 1
        positions.set(key, index)
        return index
      })
      return { definition, context, plan, indices }
    })
  return {
    queries,
    read(reader: InsightsReader, showOpportunities: boolean, showBilling: boolean, results: D1Result[]) {
      resolvedReader = reader
      const rows = results.map(rowsOf)
      const end = localDateAt(now, reader.timezone)
      const range = parseAnalyticsRange({ startDate: addLocalDays(end, 1 - Number(length)), endDate: end, timeZone: reader.timezone, now })
      const current = business(rows[0]![0]!)
      const opportunities = showOpportunities ? setupViews(rows[1]!, rows[2]!, rows[3]!, results[4]!, { now, locale: reader.locale, from: requestedDays ? `insights?days=${requestedDays}` : 'insights', billing: showBilling }) : null
      if (showOpportunities && !opportunities) throw new HTTPError({ statusCode: 404, message: 'Organization not found' })
      const shownWindow = { from: localDateBounds(range.startDate, reader.timezone).start, until: localDateBounds(range.endDate, reader.timezone).end }
      const reads = plans.flatMap(({ definition, context, plan, indices }) => {
        const values = indices.map(index => rows[index]!)
        context.business = current
        context.range = range
        context.dates = range.dates
        context.window = shownWindow
        return (reader.analytics || definition.section === 'quality') && pageShown(definition, current.booked, current.takesOrders) ? [{ definition, read: plan.read(values) }] : []
      })
      // An amount here is written short, as "฿31,300", so three numbers share a phone's width.
      const metric = (page: string, key?: string, label?: string) => {
        const result = reads.find(result => result.definition.id === page)
        const value = key ? result?.read.metrics.find(metric => metric.key === key) : result?.read.metrics[0]
        return value && result ? { page, key: value.key, label: label ?? value.label, display: value.value === null ? '—' : formatter(value.format, result.read.currency ?? null, reader.locale)(value.value) } : null
      }
      const agency = current.vertical === 'agency'
      const mixed = current.booked.includes('stay') && current.booked.some(kind => kind !== 'stay') ? mixedHeadlineLabels(current.booked, reader.locale) : undefined
      const quality = reads.find(result => result.definition.id === 'quality/overall-rating')!.read
      return {
        presentation: dashboardPresentation, labels: insightsLabels(reader.locale), close_label: platformText(reader.locale, 'cms.close'),
        index: insightsIndex(reader, current, rows[1 + setup.length]!),
        range: { start_date: range.startDate, end_date: range.endDate, label: `${formatCalendarDate(range.startDate, reader.locale, { month: 'short', day: 'numeric', year: 'numeric' })} – ${formatCalendarDate(range.endDate, reader.locale, { month: 'short', day: 'numeric', year: 'numeric' })}` },
        summary: (agency ? [metric('conversion/page-views', 'page_views'), metric('conversion/page-views', 'contact_submissions')]
          // A business that books stays and something else leads with both, each number naming its kind.
          : [...(current.booked.length ? [metric('rates/occupancy-rate', 'nights_booked'), metric('rates/bookings', 'confirmed', mixed?.bookings)] : [metric('conversion/page-views', 'page_views')]),
            metric('rates/nightly-rate', 'income', mixed?.stay_value), metric('rates/average-value', 'income', mixed?.income),
            // Four headline numbers fill their rows; the Quality card has this one too.
            mixed ? null : metric('quality/overall-rating', 'five_star')]).filter(value => value !== null),
        sections: (agency ? ['conversion'] : ['quality', 'rates', 'conversion']).map(section => ({
          id: section, title: sectionTitle(section as InsightsPageDefinition['section'], current.booked, 'all', reader.locale),
          ...(section === 'quality' && quality.ratingCounts ? { rating_counts: [
            { label: platformText(reader.locale, 'cms.insights_5_stars'), count: quality.ratingCounts.five },
            { label: platformText(reader.locale, 'cms.insights_below_5_stars'), count: quality.ratingCounts.below },
          ] } : {}),
          metrics: section === 'quality' ? quality.metrics.map(value => metric('quality/overall-rating', value.key)!) : reads.filter(result => result.definition.section === section && (agency === (result.definition.id === 'conversion/page-views')))
            .flatMap(result => agency ? result.read.metrics.map(value => metric(result.definition.id, value.key)!) : [metric(result.definition.id)!])
        })).filter(section => section.metrics.length),
        recent_issues: !agency && quality.list?.kind === 'reviews' ? quality.list.reviews.filter(review => review.rating < 5).map(({ id, author, line, image, rating, rating_label, content }) => ({ id, author, line, image: cfImageVariant(image, { width: 112, height: 112, fit: 'cover' }), rating, rating_label, content, page: 'quality/overall-rating' })) : [],
        opportunities: (opportunities?.opportunities ?? []).map(({ id, title, detail, path, progress }) => ({ id, title, detail, path, ...progress ? { progress } : {} })),
      }
    }
  }
}

const insightsLabels = (locale: string) => Object.fromEntries(Object.entries({
  performance: 'cms.performance', pages: 'cms.insights_pages', apply: 'cms.apply', cancel: 'cms.cancel', reset: 'cms.reset', start_date: 'cms.start_date', end_date: 'cms.end_date', private_feedback: 'cms.private_feedback',
  recent_issues: 'cms.recent_issues', opportunities: 'cms.opportunities', last_7_days: 'cms.last_7_days', last_30_days: 'cms.last_30_days', last_365_days: 'cms.last_365_days',
  show_all: 'cms.show_all', performance_date_range: 'cms.performance_date_range', overview: 'cms.overview', ratings: 'cms.ratings',
  view_recent_issues: 'cms.view_recent_issues', no_recent_issues_in_this_period: 'cms.no_recent_issues_in_this_period', all_insights: 'cms.all_insights',
} satisfies InsightsLabels).map(([name, key]) => [name, platformText(locale, key)])) as InsightsLabels
const percent = (part: number, whole: number) => whole ? part / whole * 100 : null
const average = (total: number, count: number, digits = 1) => count ? Math.round(total / count * 10 ** digits) / 10 ** digits : null
const dayDiff = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
const CHANNEL_LABELS: Record<string, string> = { airbnb: 'Airbnb', vrbo: 'Vrbo', booking_com: 'Booking.com' }
function insightsCurrency(currencies: string[], context: PageContext) {
  const distinct = [...new Set(currencies)]
  if (context.comparing && distinct.length > 1) return null
  if (distinct.length > 1) throw new HTTPError({ statusCode: 409, message: 'Amounts in different currencies cannot be combined', data: { code: 'MULTIPLE_INSIGHTS_CURRENCIES', field: 'currency' } })
  return distinct[0] ?? context.reader.defaultCurrency
}


/** How a number reads. Money is in the minor units of the page's currency; micros are Google Ads'. */
type Format = 'count' | 'percent' | 'rating' | 'category_rating' | 'money' | 'micros' | 'nights' | 'days' | 'people' | 'seconds' | 'text'
const count = (value: number, locale: string) => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)
function formatter(format: Format, currency: string | null, locale: string): (value: number) => string {
  if (format === 'percent') return value => new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(value / 100)
  if (format === 'category_rating') return new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format
  if (format === 'rating') return value => new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 2 }).format(value)
  if (format === 'money') return value => paymentMoney(Math.round(value), currency, locale, 'omit_whole_fraction')
  if (format === 'micros') return value => new Intl.NumberFormat(locale, { style: 'currency', currency: currency! }).format(value / 1_000_000)
  if (format === 'nights') return value => value === 1 ? platformText(locale, 'stay.one_night') : platformText(locale, 'stay.nights_count', { count: count(value, locale) })
  if (format === 'days') return value => new Intl.NumberFormat(locale, { style: 'unit', unit: 'day', unitDisplay: 'long', maximumFractionDigits: 1 }).format(value)
  if (format === 'seconds') return value => `${Math.floor(value / 60)}:${String(Math.round(value % 60)).padStart(2, '0')}`
  return value => count(value, locale)
}
function comparisonRange(range: PageContext['range'], compare: InsightsComparison): PageContext['range'] {
  if (compare === 'none') return { ...range, previousStartDate: range.startDate, previousEndDate: range.endDate }
  return compare === 'last_year'
    ? { ...range, previousStartDate: lastYearBoundary(range.startDate), previousEndDate: lastYearBoundary(range.endDate) }
    : range
}
const previousDates = (range: PageContext['range']) => Array.from(
  { length: dayDiff(range.previousStartDate, range.previousEndDate) + 1 }, (_, index) => addLocalDays(range.previousStartDate, index),
)
const shortDate = (date: string, locale: string) => formatCalendarDate(date, locale, { month: 'short', day: 'numeric' })

/**
 * The days behind each point of a chart: one, or from four weeks up a week from
 * Monday, as Airbnb draws a month. The first and last weeks are cut to the
 * range, so the points hold exactly what the headline numbers count.
 */
function chartSpans(dates: string[]): string[][] {
  if (dates.length < 28) return dates.map(date => [date])
  const spans: string[][] = []
  for (const date of dates) {
    if (!spans.length || new Date(`${date}T00:00:00Z`).getUTCDay() === 1) spans.push([])
    spans.at(-1)!.push(date)
  }
  return spans
}
/** The earlier period's days under each of those points; a February 29 with none a year before has an empty one. */
function priorSpans({ range, compare }: Pick<PageContext, 'range' | 'compare'>): string[][] {
  const dates = previousDates(range), spans = chartSpans(range.dates)
  const starts = spans.map(([first]) => compare !== 'last_year' ? addLocalDays(range.previousStartDate, dayDiff(range.startDate, first!))
    : first === range.startDate ? lastYearBoundary(first) : lastYear(first!))
  return starts.map((start, index) => dates.filter(date => date >= start && (index === starts.length - 1 || date < starts[index + 1]!)))
}
const spanLabel = (span: string[], locale: string) => span.length > 1 ? formatCalendarRange(span[0]!, span.at(-1)!, locale) : span[0] ? shortDate(span[0], locale) : ''

/** One headline number and its value at each point of its chart. */
interface Metric { key: string; label: string; value: number | null; format: Format; text?: string | null; daily?: Array<number | null>; has_data?: boolean; previous?: Pick<Metric, 'value' | 'daily' | 'has_data'> }

/** Accumulators over the points of the range's chart, or of the earlier period's, by the local day each record falls on. */
function days(context: PageContext, prior = context.comparing) {
  const spans = prior ? priorSpans(context) : chartSpans(context.range.dates)
  const index = new Map(spans.flatMap((span, position) => span.map(date => [date, position] as const)))
  const group = <T>(rows: T[], dayOf: (row: T) => string) => {
    const buckets = spans.map(() => [] as T[])
    for (const row of rows) {
      const at = index.get(dayOf(row))
      if (at !== undefined) buckets[at]!.push(row)
    }
    return buckets
  }
  const aggregate = <T>(rows: T[], dayOf: (row: T) => string, measure: (rows: T[]) => number) => {
    const buckets = group(rows, dayOf)
    return { daily: buckets.map(measure), has_data: buckets.some(bucket => bucket.length > 0) }
  }
  return {
    has: (date: string) => index.has(date),
    aggregate,
    sum: <T>(rows: T[], dayOf: (row: T) => string, value: (row: T) => number) =>
      aggregate(rows, dayOf, bucket => bucket.reduce((total, row) => total + value(row), 0)),
    each: <T>(rows: T[], dayOf: (row: T) => string, measure: (rows: T[]) => number | null) =>
      group(rows, dayOf).map(measure),
  }
}

/** Groups rows by offering, in the order of the measure, largest first; `offerings` are there with or without rows. */
function byOffering<T extends { product_id: string; product_name: string }>(rows: T[], values: (rows: T[]) => Array<number | null>, offerings: ReadonlyArray<{ id: string; name: string }> = []) {
  const groups = new Map<string, { label: string; rows: T[] }>(offerings.map(({ id, name }) => [id, { label: name, rows: [] }]))
  for (const row of rows) {
    const group = groups.get(row.product_id) ?? { label: row.product_name, rows: [] }
    group.rows.push(row)
    groups.set(row.product_id, group)
  }
  return [...groups].map(([key, group]) => ({ key, label: group.label, values: values(group.rows) }))
    .sort((a, b) => (b.values[0] ?? -1) - (a.values[0] ?? -1) || a.label.localeCompare(b.label))
}

interface BookingRow {
  id: string; product_id: string; product_name: string; kind: InsightsKind; status: string; starts_at: string; ends_at: string; timezone: string
  party_size: number; total_minor: number | null; currency: string | null; channel: string; owner: string; website_source: string | null
  user_id: string | null; created_at: string; received_at: string | null; returning: number
  /** A stay moved partway through: its runs of nights per home; null for every other booking. */
  segments_json: string | null
  /** The nights of this row when it is one home's part of a moved stay. */
  nights?: number
}
const bookingRow = (row: Row): BookingRow => ({
  id: String(row.id), product_id: String(row.product_id), product_name: String(row.product_name), kind: row.kind as InsightsKind, status: String(row.status),
  starts_at: String(row.starts_at), ends_at: String(row.ends_at), timezone: String(row.timezone), party_size: num(row.party_size),
  total_minor: row.total_minor === null ? null : num(row.total_minor), currency: text(row.currency), channel: String(row.channel), owner: String(row.owner),
  website_source: text(row.website_source), user_id: text(row.user_id), created_at: String(row.created_at), received_at: text(row.received_at), returning: num(row.booked_before),
  segments_json: text(row.segments_json),
})

/** Bookings read per home: a stay moved partway through is one row at each home it was at, with that home's nights and its share of the total. */
const atEachHome = (rows: BookingRow[]): BookingRow[] => rows.flatMap(row => {
  const segments = staySegmentsFrom(row.segments_json)
  return segments && row.total_minor !== null ? staySegmentShares(row.total_minor, segments)
    .map(share => ({ ...row, product_id: share.product_id, product_name: share.name, total_minor: share.amount, nights: share.nights })) : [row]
})

/**
 * Reads one page for the reader. The range is the business's own calendar
 * days, the last 30 by default. Bookings & rates count the bookings that
 * start in the range; Conversion counts the bookings made in it (received live:
 * a channel's imported history has no time it was made).
 */
const listingBedrooms = "CASE WHEN c.bedrooms >= 5 THEN '5+' ELSE CAST(c.bedrooms AS TEXT) END"
const listingRegion = "COALESCE(NULLIF(trim(l.address ->> '$.locality'), ''), NULLIF(trim(l.address ->> '$.administrativeArea'), ''))"
const listingLocations = 'LEFT JOIN business_locations l ON l.organization_id = c.organization_id AND l.id = c.location_id'
const listingAmenities = "SELECT value ->> '$.code' AS code FROM json_each(c.amenities) WHERE value ->> '$.available' = 1"

function listingScope(context: PageContext, organization: string, product: string): InsightsScope {
  const filters = context.listings ?? []
  if (!filters.length) return { sql: '', params: [] }
  const predicates: Record<InsightsListingFilter, string> = {
    product_id: 'c.product_id IN (SELECT value FROM json_each(?))',
    bedrooms: `${listingBedrooms} IN (SELECT value FROM json_each(?))`,
    region: `${listingRegion} IN (SELECT value FROM json_each(?))`,
    amenities: `NOT EXISTS (SELECT value FROM json_each(?) EXCEPT ${listingAmenities})`,
  }
  return {
    sql: `AND EXISTS (SELECT 1 FROM product_stay_configs c ${filters.some(filter => filter.param === 'region') ? listingLocations : ''}
      JOIN organization tenant ON tenant.id = c.organization_id AND tenant.vertical = 'lodging'
      WHERE c.organization_id = ${organization} AND c.product_id = ${product}
      ${filters.map(({ param }) => `AND ${predicates[param]}`).join(' ')})`,
    params: filters.map(({ selected }) => JSON.stringify(selected)),
  }
}

/** The active homes the page's filters keep, from the business read; someone who reads only their own visits' reviews is not shown the rest. */
function filteredHomes({ business, kind, locationId, listings = [], reader }: PageContext): ListingHome[] {
  if (!reader.analytics || (kind !== 'all' && kind !== 'stay')) return []
  const keeps: Record<InsightsListingFilter, (home: ListingHome, selected: string[]) => boolean> = {
    product_id: (home, selected) => selected.includes(home.id),
    bedrooms: (home, selected) => home.bedrooms !== null && selected.includes(home.bedrooms),
    region: (home, selected) => home.region !== null && selected.includes(home.region),
    amenities: (home, selected) => selected.every(code => home.amenities.includes(code)),
  }
  return (business.homes ?? []).filter(home => home.active === 1 && (!locationId || home.location_id === locationId)
    && listings.every(({ param, selected }) => keeps[param](home, selected)))
}

function listingOptions(context: PageContext): NonNullable<InsightsPage['filters']['listings']> {
  const { locale } = context.reader
  const homes = context.business.homes ?? []
  const amenities = stayAmenities(locale)
  const unique = (values: string[]) => [...new Set(values)].sort((a, b) => a.localeCompare(b, locale, { numeric: true }))
  const options = {
    product_id: homes.map(home => ({ value: home.id, label: home.name })).sort((a, b) => a.label.localeCompare(b.label, locale)),
    bedrooms: unique(homes.flatMap(home => home.bedrooms === null ? [] : [home.bedrooms])).map(value => ({
      value, label: platformText(locale, 'cms.insights_bedroom_count', { count: value }),
    })),
    region: unique(homes.flatMap(home => home.region === null ? [] : [home.region])).map(value => ({ value, label: value })),
    amenities: unique(homes.flatMap(home => home.amenities)).filter(isStayAmenity).map(value => ({ value, label: amenities[value].label })).sort((a, b) => a.label.localeCompare(b.label, locale)),
  }
  return INSIGHTS_LISTING_FILTERS.map(param => ({
    param, label: platformText(locale, `cms.insights_filter_${param}`), options: options[param],
    selected: context.listings?.find(filter => filter.param === param)?.selected ?? [],
  })).filter(choice => choice.options.length || choice.selected.length)
}

function insightsFilters(pageId: string, query: InsightsQuery) {
  const definition = insightsPage(pageId)
  if (!definition) throw new HTTPError({ statusCode: 404, message: 'Insights page not found', data: { code: 'INSIGHTS_PAGE_NOT_FOUND', field: 'page' } })
  const kind = (query.kind ?? 'all') as InsightsKindFilter
  if (kind !== 'all' && !(INSIGHTS_KINDS as readonly string[]).includes(kind)) throw new HTTPError({ statusCode: 400, message: `kind must be all or one of ${INSIGHTS_KINDS.join(', ')}`, data: { code: 'INVALID_FILTER', field: 'kind' } })
  if (kind !== 'all' && (definition.filters === 'range' || !pageKinds(definition, kind).length)) throw new HTTPError({ statusCode: 400, message: `${pageTitle(definition.id, [kind], kind)} is not read by kind ${kind}`, data: { code: 'INVALID_FILTER', field: 'kind' } })
  const locationId = query.location_id || null
  const currency = query.currency?.toUpperCase() || null
  if (currency && !('orders' in definition)) throw new HTTPError({ statusCode: 400, message: 'This page is not read by currency', data: { code: 'INVALID_FILTER', field: 'currency' } })
  if (currency && !/^[A-Z]{3}$/.test(currency)) throw new HTTPError({ statusCode: 400, message: 'currency must be a three-letter code', data: { code: 'INVALID_FILTER', field: 'currency' } })
  if (locationId && definition.filters !== 'kind_location') throw new HTTPError({ statusCode: 400, message: 'This page is not read by location', data: { code: 'INVALID_FILTER', field: 'location_id' } })
  const compare = query.compare ?? 'previous_period'
  if (!INSIGHTS_COMPARISONS.some(value => value === compare)) throw new HTTPError({ statusCode: 400, message: 'Invalid comparison', data: { code: 'INVALID_FILTER', field: 'compare' } })
  const listings = INSIGHTS_LISTING_FILTERS.flatMap(param => {
    const value = query[param]
    if (value === undefined) return []
    const invalid = () => new HTTPError({ statusCode: 400, message: 'Invalid listing filter', data: { code: 'INVALID_FILTER', field: param } })
    let selected: unknown
    try { selected = JSON.parse(value) } catch { throw invalid() }
    if (!Array.isArray(selected) || !selected.length || !selected.every((part): part is string => typeof part === 'string' && part.length > 0) || selected.some(part => part.length > 200) || selected.length > 100
      || (param === 'bedrooms' && !selected.every(part => /^[0-4]$/.test(part) || part === '5+'))
      || (param === 'amenities' && !selected.every(isStayAmenity))) {
      throw invalid()
    }
    return [{ param, selected: [...new Set(selected)] }]
  })
  if (listings.length && !supportsInsightsListingFilters(definition)) throw new HTTPError({ statusCode: 400, message: 'This report cannot be filtered by listing', data: { code: 'INVALID_FILTER', field: listings[0]!.param } })
  return { definition, kind, locationId, currency, compare: compare as InsightsComparison, listings }
}

/** A metric page joins the same authorized-resource batch as its membership. */
export function prepareStoredInsightsPage(db: DbClient, pageId: string, query: InsightsQuery) {
  const { definition, kind, locationId, currency, compare, listings } = insightsFilters(pageId, query)
  if (definition.section === 'marketing') throw new Error('Marketing reads belong to their provider')
  const access = dashboardInsightsAccess(), now = new Date()
  const utc = localDateAt(now, 'UTC')
  // An omitted boundary is resolved only after the batch returns the tenant's
  // timezone. Query the envelope of all possible local dates in the meantime.
  const queryRange = comparisonRange(parseAnalyticsRange({ startDate: query.start_date ?? (query.end_date ? undefined : addLocalDays(utc, -30)), endDate: query.end_date ?? addLocalDays(utc, 1), timeZone: 'UTC', now }, 367), compare)
  const range = {
    ...queryRange, startDate: addLocalDays(queryRange.startDate, -1), endDate: addLocalDays(queryRange.endDate, 1),
    previousStartDate: addLocalDays(queryRange.previousStartDate, -1), previousEndDate: addLocalDays(queryRange.previousEndDate, 1),
  }
  let reader: InsightsReader | undefined
  const context: PageContext = {
    db, definition, kind, locationId, currency, compare, listings,
    get reader() { if (!reader) throw new Error('Insights must resolve its authorized reader before decoding'); return reader },
    organization: definition.section === 'quality' ? access.organization : access.analyticsOrganization, reviewScope: access.reviewScope,
    range, dates: queryRange.dates, window: { from: localDateBounds(range.previousStartDate, 'UTC').start, until: localDateBounds(range.endDate, 'UTC').end }, business: { booked: [], hasMenu: false, takesOrders: false, locations: [] }
  }
  const plan = pageReadPlan(context)
  return {
    queries: [businessQuery(access.organization, supportsInsightsListingFilters(definition)), reviewCategoryQuery(access.organization), ...plan.queries], read(resolved: InsightsReader, results: D1Result[]) {
      reader = resolved
      if (!reader.analytics && definition.section !== 'quality') throw new HTTPError({ statusCode: 403, message: 'Access denied', data: { code: 'FORBIDDEN', field: 'permissions' } })
      context.range = comparisonRange(parseAnalyticsRange({ startDate: query.start_date, endDate: query.end_date, timeZone: reader.timezone, now }), compare)
      context.dates = context.range.dates
      context.window = { from: localDateBounds(context.range.startDate, reader.timezone).start, until: localDateBounds(context.range.endDate, reader.timezone).end }
      const [businessRows, categories, ...rows] = results.map(rowsOf)
      context.business = business(businessRows![0]!)
      return formatStoredInsightsPage(context, plan, rows, categories!)
    }
  }
}

export async function readInsightsPage(db: DbClient, reader: InsightsReader, pageId: string, query: InsightsQuery, env: CloudflareEnv): Promise<InsightsPage> {
  const { definition, kind, locationId, currency, compare, listings } = insightsFilters(pageId, query)
  if (!reader.analytics && definition.section !== 'quality') throw new HTTPError({ statusCode: 403, message: 'Access denied', data: { code: 'FORBIDDEN', field: 'permissions' } })
  const range = comparisonRange(parseAnalyticsRange({ startDate: query.start_date || undefined, endDate: query.end_date || undefined, timeZone: reader.timezone, now: new Date() }), compare)
  const window = { from: localDateBounds(range.previousStartDate, reader.timezone).start, until: localDateBounds(range.endDate, reader.timezone).end }
  const context: PageContext = { db, reader, organization: organizationScope(reader.organizationId), reviewScope: reader.analytics ? null : assignedReviewScope(assignedGuestThreadScope('q', reader.userId)), definition, kind, locationId, currency, compare, listings, dates: range.dates, range, window, business: { booked: [], hasMenu: false, takesOrders: false, locations: [] } }
  const plan = definition.section === 'marketing' ? null : pageReadPlan(context)
  const [businessRows, categories, ...rows] = (await executeBatch(db, [
    businessQuery(context.organization, supportsInsightsListingFilters(definition)), reviewCategoryQuery(context.organization), ...(plan?.queries ?? []),
  ], { operation: 'read Insights page' })).map(rowsOf)
  context.business = business(businessRows![0])
  return plan ? formatStoredInsightsPage(context, plan, rows, categories!)
    : formatInsightsPage(context, await MARKETING_READS[definition.id as keyof typeof MARKETING_READS](env, context), categories!)
}

function formatStoredInsightsPage(context: PageContext, plan: PageReadPlan, rows: Row[][], categories: Row[]) {
  const current = plan.read(rows)
  if (context.compare === 'none') return formatInsightsPage(context, current, categories)
  const { dates, currency } = context
  context.dates = previousDates(context.range)
  context.comparing = true
  if (context.definition.id === 'rates/orders') context.currency = current.currency!
  const prior = plan.read(rows)
  context.dates = dates
  context.currency = currency
  context.comparing = false
  return formatInsightsPage(context, current, categories, prior)
}

function formatInsightsPage(context: PageContext, read: PageRead, categories: Row[], prior?: PageRead): InsightsPage {
  const { definition, kind, locationId, range } = context
  const { booked, hasMenu, takesOrders, locations } = context.business
  const kinds = covered(definition, booked)
  const locale = context.reader.locale
  if (context.listings?.length && context.business.vertical !== 'lodging') {
    throw new HTTPError({ statusCode: 400, message: 'This workspace does not report on listings', data: { code: 'INVALID_FILTER', field: context.listings[0]!.param } })
  }
  const compare = context.compare ?? 'previous_period'
  // The legend names years only when its dates are not all in one.
  const years = range.previousStartDate.slice(0, 4) !== range.endDate.slice(0, 4)
  const earlier = priorSpans({ range, compare })
  // A page is there only for a business that books what it reads; the refusal names what this one books and its pages.
  const booksWords = booked.length ? `books ${booked.join(', ')}` : 'books nothing yet'
  if (!pageShown(definition, booked, takesOrders)) throw new HTTPError({ statusCode: 404, message: `${definition.id} reads ${definition.kinds?.join(', ')}; this business ${booksWords}. Its pages: ${INSIGHTS_PAGES.filter(page => pageShown(page, booked, takesOrders)).map(page => page.id).join(', ')}`, data: { code: 'INSIGHTS_PAGE_NOT_FOUND', field: 'page' } })
  if (kind !== 'all' && !booked.includes(kind)) throw new HTTPError({ statusCode: 400, message: `This business ${booksWords}, not ${kind}`, data: { code: 'INVALID_FILTER', field: 'kind' } })
  if (locationId && !locations.some(location => location.id === locationId)) throw new HTTPError({ statusCode: 404, message: 'Location not found', data: { code: 'LOCATION_NOT_FOUND', field: 'location_id' } })

  if ('category' in definition && !categories.some(row => row.category === definition.category)) {
    throw new HTTPError({ statusCode: 404, message: 'Insights page not found', data: { code: 'INSIGHTS_PAGE_NOT_FOUND', field: 'page' } })
  }

  // One chip names what is shown and opens the kinds and locations the page reads, when there is more than one of either.
  const choices = [
    ...definition.filters !== 'range' && kinds.length > 1 ? [{
      param: 'kind' as const, legend: platformText(context.reader.locale, 'cms.insights_what'), selected: kind,
      options: [{ value: 'all', label: platformText(context.reader.locale, 'cms.insights_all_offerings') }, ...kinds.map(value => ({ value, label: insightsKindLabels(context.reader.locale)[value] }))]
    }] : [],
    ...definition.filters === 'kind_location' && locations.length > 1 ? [{
      param: 'location_id' as const, legend: platformText(context.reader.locale, 'vertical.restaurant.location'), selected: locationId ?? 'all',
      options: [{ value: 'all', label: platformText(context.reader.locale, 'cms.all_locations') }, ...locations.map(location => ({ value: location.id, label: location.title }))]
    }] : [],
    ...read.currencies && read.currencies.length > 1 ? [{
      param: 'currency' as const, legend: platformText(context.reader.locale, 'cms.insights_currency'), selected: read.currency!,
      options: read.currencies.map(value => ({ value, label: value.toUpperCase() }))
    }] : [],
  ]
  const chosen = (param: string, value: string) => choices.find(choice => choice.param === param)?.options.find(option => option.value === value)?.label
  const show = (format: Format) => formatter(format, read.currency ?? null, context.reader.locale)
  const list = read.list
  const sameMoney = !prior || read.currency === prior.currency
  const offeringRow = ({ key, label, values: [value] }: RowsRead['rows'][number], format: Format, earlierRows: RowsRead['rows'] | undefined) => {
    // A unit's row has the name of one of its active homes, and that home's photo.
    const home = context.business.homes?.filter(({ id, unit_id, name, active }) => id === key || (unit_id === key && active === 1 && name === label))
      .sort((a, b) => a.id < b.id ? -1 : 1)[0]
    const before = earlierRows?.find(row => row.key === key)?.values[0]
    return {
      ...(home ? { image_url: home.image_url } : {}), ...(format === 'percent' ? { share: value } : {}),
      ...(compare === 'none' ? {} : { change: format === 'money' && !sameMoney ? '—' : changePrinted(value ?? null, before ?? null, format, locale) }),
    }
  }
  const rowsTable = (table: RowsRead, earlierTable?: RowsRead) => ({
    ...(table.offerings ? {
      rate_label: table.columns[0]!.format === 'percent' ? platformText(locale, 'cms.insights_rate') : table.columns[0]!.label,
      ...(compare === 'none' ? {} : { change_label: platformText(locale, 'cms.insights_change') }),
    } : {}),
    heading: table.heading, columns: table.columns.map(column => ({ label: column.label })), empty: platformText(context.reader.locale, 'cms.insights_nothing_in_this_range_matches_these_filters'),
    rows: table.rows.map(row => ({ key: row.key, label: row.label, ...(table.offerings ? offeringRow(row, table.columns[0]!.format, earlierTable?.rows) : {}), cells: row.values.map((value, position) => value === null ? '—' : show(table.columns[position]!.format)(value)) })),
  })
  return {
    labels: insightsLabels(context.reader.locale),
    index: insightsIndex(context.reader, context.business, categories),
    category_averages: read.categoryAverages,
    title: pageTitle(definition.id, kinds, kind, context.reader.locale),
    subtitle: read.subtitle ?? null,
    note: hasMenu && !takesOrders && (definition.section === 'rates' || definition.id === 'conversion/booking-conversion')
      ? platformText(context.reader.locale, 'cms.insights_your_menu_is_not_booked_so_its_dishes_count_only_under_page_views_and_top_pages') : read.note ?? null,
    action: read.action ?? null,
    values: read.values ?? null,
    filters: {
      offering: choices.length ? { label: [chosen('kind', kind) ?? platformText(context.reader.locale, 'cms.insights_all_offerings'), locationId ? chosen('location_id', locationId) : null].filter(Boolean).join(' · '), choices } : null,
      compare: {
        label: platformText(locale, 'cms.insights_compare'), selected: compare,
        options: INSIGHTS_COMPARISONS.map(value => ({ value, label: platformText(locale, `cms.insights_compare_${value}`) })),
      },
      listings: context.business.vertical === 'lodging' && supportsInsightsListingFilters(definition) ? listingOptions(context) : undefined,
      range: { today: localDateAt(new Date(), context.reader.timezone), start_date: range.startDate, end_date: range.endDate,
        start_label: shortDate(range.startDate, context.reader.locale), end_label: shortDate(range.endDate, context.reader.locale) },
    },
    metrics: read.metrics.map(metric => ({
      key: metric.key, label: metric.label, chartable: !!metric.daily,
      display: metric.format === 'text' ? metric.text ?? '—' : metric.value === null ? '—' : show(metric.format)(metric.value)
    })),
    series: {
      dates: chartSpans(range.dates).map(span => ({ date: span[0]!, label: spanLabel(span, locale) })),
      current_period_label: periodLabel(range.startDate, range.endDate, locale, range.startDate.slice(0, 4) !== range.endDate.slice(0, 4)),
      ...(prior || read.metrics.some(metric => metric.previous) ? { previous_date_labels: earlier.map(span => spanLabel(span, locale)), period_labels: [
        periodLabel(range.startDate, range.endDate, locale, years),
        periodLabel(range.previousStartDate, range.previousEndDate, locale, years),
      ] } : {}),
      charts: Object.fromEntries(read.metrics.filter(metric => metric.daily).map(metric => {
        const historical = prior?.metrics.find(candidate => candidate.key === metric.key)
        const comparable = metric.format !== 'money' || historical?.has_data === false || read.currency === prior?.currency
        const previous = metric.previous ?? (comparable ? historical : undefined)
        const aligned = previous?.daily ? { ...previous, daily: previous.daily.map((value, index) => earlier[index]!.length ? value : null) } : previous
        return [metric.key, chart(metric, aligned, show(metric.format), locale, range.dates.length, compare === 'last_year')]
      })),
      empty: nothingIn(definition, read) ? emptyChart(definition, kinds, kind, locale) : undefined,
    },
    list: !list ? null : list.kind === 'reviews' ? { ...list, heading: platformText(locale, 'cms.insights_recent_reviews'), read_more: platformText(locale, 'cms.read_more'),
      show_all: platformText(locale, 'cms.insights_show_reviews', { count: count(list.reviews.length, locale) }),
      homes: list.homes?.rows.length ? rowsTable(list.homes, prior?.list?.kind === 'reviews' ? prior.list.homes : undefined) : undefined, empty: 'category' in definition
      ? platformText(context.reader.locale, 'cms.insights_no_category_ratings', { category: reviewCategoryLabel(definition.category, context.reader.locale) })
      : insightsWording(booked, kind, context.reader.locale).reviews_empty } : {
      kind: 'rows', ...rowsTable(list, prior?.list?.kind === 'rows' ? prior.list : undefined), also: (list.also ?? []).map(table => rowsTable(table)),
    },
  }
}

/** A number's chart: five ticks from zero to a round top, the unit written on the bottom and top tick only, and each point as it reads. */
/** Whether a page's period has nothing in it: a counted zero or no value on every day. Homes have nights in any period, so occupancy asks for a booked one. */
function nothingIn(definition: InsightsPageDefinition, { list, metrics }: PageRead) {
  if (definition.section === 'quality') return list?.kind === 'reviews' && !list.reviews.length
  return metrics.filter(metric => definition.id !== 'rates/occupancy-rate' || metric.key === 'nights_booked')
    .every(({ daily, has_data }) => !daily || daily.every(value => value === null || (value === 0 && has_data !== undefined)))
}

function periodLabel(start: string, end: string, locale: string, year: boolean) {
  const show = (date: string) => year ? formatCalendarDate(date, locale, { month: 'short', day: 'numeric', year: 'numeric' }) : shortDate(date, locale)
  return start === end ? show(start) : `${show(start)} – ${show(end)}`
}

/** A row's change from the earlier period: points for a share, a percentage for anything else, a dash when there is nothing to compare. */
function changePrinted(value: number | null, before: number | null, format: Format, locale: string) {
  if (value === null || before === null || (format !== 'percent' && !before && value !== before)) return '—'
  const difference = format === 'percent' ? value - before : before ? (value - before) / Math.abs(before) * 100 : 0
  const signed = { minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: 'exceptZero' } as const
  return format === 'percent' ? platformText(locale, 'cms.insights_percentage_points', { value: new Intl.NumberFormat(locale, signed).format(difference) })
    : new Intl.NumberFormat(locale, { ...signed, style: 'percent' }).format(difference / 100)
}

function chart(metric: Metric, previous: Pick<Metric, 'value' | 'daily' | 'has_data'> | undefined, show: (value: number) => string, locale: string, length: number, lastYear: boolean) {
  const prior = previous?.daily?.some(value => value !== null) ? previous.daily : undefined
  const values = [...metric.daily!, ...prior ?? []].filter((value): value is number => value !== null)
  const top = Math.max(0, ...values)
  const minimum = Math.floor(Math.min(0, ...values) / 4) * 4
  const maximum = metric.key === 'five_star' || (metric.format === 'percent' && !top) ? 100
    : metric.format === 'rating' || metric.format === 'category_rating' ? 5
      : top <= 4 ? 4 : metric.format === 'percent' && top <= 100 ? [8, 12, 20, 40, 60, 80, 100].find(round => round >= top)! : Math.ceil(top / 4) * 4
  const bare = metric.format === 'nights' || metric.format === 'days' ? (value: number) => count(value, locale) : show
  const points = (daily: Array<number | null>) => daily.map(value => ({
    value,
    display: value === null ? platformText(locale, 'cms.insights_no_metric', { metric: metric.label }) : platformText(locale, 'cms.insights_value_metric', { value: show(value), metric: metric.label }),
  }))
  const before = prior && previous?.has_data !== false ? previous?.value : null
  const value = metric.has_data === false ? null : metric.value
  const isRate = metric.format === 'percent'
  const difference = value != null && before != null ? value - before : null
  const change = difference === null ? null
    : isRate || difference === 0 ? difference
      : before ? difference / Math.abs(before) * 100 : null
  const rounded = change === null ? null : Math.sign(change) * Math.round(Math.abs(change) * 10)
  const number = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  const printed = rounded === null ? '' : isRate
    ? platformText(locale, 'cms.insights_percentage_points', { value: number.format(Math.abs(rounded) / 10) })
    : new Intl.NumberFormat(locale, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Math.abs(rounded) / 1000)
  const duration = new Intl.NumberFormat(locale, { style: 'unit', unit: 'day', unitDisplay: 'long' }).format(length)
  const sentence = value != null && before != null ? platformText(locale,
    `cms.insights_${lastYear ? 'year' : 'period'}_${rounded === 0 ? 'same' : rounded === null ? 'from_zero' : rounded > 0 ? 'up' : 'down'}`,
    { metric: metric.label, change: printed, duration, value: show(value) }) : undefined
  // A share's ends read "0.0%" and "100.0%", as Airbnb writes them.
  const end = metric.format === 'percent' ? (value: number) => new Intl.NumberFormat(locale, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value / 100) : show
  return {
    axis: [0, 1, 2, 3, 4].map(step => {
      const value = minimum + (maximum - minimum) * step / 4
      return { value, label: (step === 0 || step === 4 ? end : bare)(value) }
    }),
    points: points(metric.daily!),
    previous_points: prior ? points(prior) : undefined,
    change_sentence: sentence,
  }
}

interface PageContext {
  organization: InsightsScope
  reviewScope: InsightsScope | null
  db: DbClient
  reader: InsightsReader
  definition: InsightsPageDefinition
  kind: InsightsKindFilter
  locationId: string | null
  /** Upper-case ISO code the page was asked to read; null reads the business's own. */
  currency: string | null
  dates: string[]
  compare?: InsightsComparison
  listings?: Array<{ param: InsightsListingFilter; selected: string[] }>
  comparing?: boolean
  range: ReturnType<typeof parseAnalyticsRange>
  /** The range as instants: [from, until). */
  window: { from: string; until: string }
  /** What the business books, its menu and locations, read in the page's batch: the page's words and choices follow it. */
  business: Business
}
type Review = Extract<NonNullable<InsightsPage['list']>, { kind: 'reviews' }>['reviews'][number]
/** `offerings`: a row is a home or another offering, drawn with its photo and its change from the earlier period. */
interface RowsRead { heading: string; offerings?: boolean; columns: Array<{ label: string; format: Format }>; rows: Array<{ key: string; label: string; values: Array<number | null> }> }
type CategoryAverage = NonNullable<InsightsPage['category_averages']>[number]
interface PageRead {
  categoryAverages?: CategoryAverage[]
  ratingCounts?: { five: number; below: number }
  metrics: Metric[]
  list: RowsRead & { kind: 'rows'; also?: RowsRead[] } | { kind: 'reviews'; reviews: Array<Review & { image?: string | null }>; homes?: RowsRead } | null
  subtitle?: string
  note?: string
  action?: { label: string; to: string }
  /** A provider page's numbers, read after the page is drawn: the request that reads them. */
  values?: string
  currency?: string | null
  /** Every currency the page's range holds, when it reads one at a time. */
  currencies?: string[]
}

/** The bookings of the page's kinds (and location), in a window of one of their times. */
function bookingsQuery(context: PageContext, window: 'starts' | 'received', where = '', homeSegments = false): BatchQuery {
  const kinds = pageKinds(context.definition, context.kind)
  const listing = homeSegments ? { sql: '', params: [] } : listingScope(context, 'b.organization_id', 'b.product_id')
  // A booking starts on its own local day; the instants a day wider either side are narrowed in code.
  const bounds = window === 'starts'
    ? { sql: 'b.starts_at >= ? AND b.starts_at < ?', params: [addLocalDays(context.range.previousStartDate, -1), addLocalDays(context.range.endDate, 2)] }
    : { sql: 'b.received_at >= ? AND b.received_at < ?', params: [context.window.from, context.window.until] }
  return {
    query: `SELECT b.id, b.organization_id, b.product_id, p.name AS product_name, p.kind, b.status, b.starts_at, b.ends_at, b.timezone, b.party_size, b.total_minor, b.currency,
        CASE WHEN b.product_session_id IS NULL THEN ${staySegmentsSql('b')} END AS segments_json,
        b.channel, b.owner, b.website_source, b.user_id, b.created_at, b.received_at,
        b.user_id IS NOT NULL AND EXISTS (SELECT 1 FROM bookings e WHERE e.organization_id = b.organization_id AND e.user_id = b.user_id AND e.created_at < b.created_at) AS booked_before
      FROM bookings b JOIN products p ON p.organization_id = b.organization_id AND p.id = b.product_id
      WHERE b.organization_id = ${context.organization.sql} AND p.kind IN (SELECT value FROM json_each(?)) ${context.locationId ? 'AND b.location_id = ?' : ''} AND ${bounds.sql} ${listing.sql} ${where}`,
    params: [...context.organization.params, JSON.stringify(kinds), ...(context.locationId ? [context.locationId] : []), ...bounds.params, ...listing.params],
  }
}

/** Read the report's bookings once and total each ledger before joining it; a page's own further statements ride the same batch. */
function bookingsWithIncome(context: PageContext, also: BatchQuery[] = []) {
  const bookings = bookingsQuery(context, 'starts')
  const organization = context.organization
  const queries: BatchQuery[] = [{
    query: `WITH scoped AS (${bookings.query}),
      online AS (
        SELECT p.subject_id AS booking_id, SUM(p.captured_amount - p.refunded_amount) AS amount, SUM(p.refunded_amount) AS refunded, json_group_array(DISTINCT p.currency) AS currencies
          FROM payments p JOIN scoped b ON b.id = p.subject_id
         WHERE p.organization_id = ${context.organization.sql} AND p.subject_type = 'booking' AND p.captured_amount > 0 GROUP BY p.subject_id
      ),
      offline AS (
        SELECT p.booking_id, SUM(p.amount_minor) AS amount, SUM(-MIN(p.amount_minor, 0)) AS refunded, json_group_array(DISTINCT p.currency) AS currencies
          FROM offline_payments p JOIN scoped b ON b.id = p.booking_id
         WHERE p.organization_id = ${context.organization.sql} AND p.purpose <> 'deposit' GROUP BY p.booking_id
      )
      SELECT b.*, online.amount AS online_amount, online.refunded AS online_refunded,
             offline.amount AS offline_amount, offline.refunded AS offline_refunded, online.currencies AS online_currencies, offline.currencies AS offline_currencies
        FROM scoped b LEFT JOIN online ON online.booking_id = b.id LEFT JOIN offline ON offline.booking_id = b.id`,
    params: [...bookings.params!, ...organization.params, ...organization.params],
  }, ...also]
  return {
    queries, read([rows, ...alsoRows]: Row[][]) {
      const income = rows!.map(row => ({
        ...bookingRow(row),
        online_amount: row.online_amount === null ? null : num(row.online_amount),
        online_refunded: num(row.online_refunded),
        offline_amount: row.offline_amount === null ? null : num(row.offline_amount),
        offline_refunded: num(row.offline_refunded),
        currencies: [...(row.online_amount === null ? [] : JSON.parse(String(row.online_currencies)) as string[]), ...(row.offline_amount === null ? [] : JSON.parse(String(row.offline_currencies)) as string[])],
      })).filter(inRange(context))
      return { bookings: income, also: alsoRows }
    }
  }
}

const startDay = (row: BookingRow) => bookingDay(row.starts_at, row.timezone)
const receivedDay = (context: PageContext) => (row: BookingRow) => localDateAt(new Date(row.received_at!), context.reader.timezone)
const inRange = (context: PageContext) => (row: BookingRow) => context.dates.includes(startDay(row))
const nightsOf = (row: BookingRow) => row.nights ?? dayDiff(startDay(row), bookingDay(row.ends_at, row.timezone))


interface PageReadPlan { queries: BatchQuery[]; read: (rows: Row[][]) => PageRead }
function reviewCategoryQuery(organization: InsightsScope): BatchQuery {
  return {
    query: `SELECT DISTINCT c.category FROM review_category_ratings c
      JOIN reviews r ON r.id = c.review_id
      WHERE r.organization_id = ${organization.sql} AND r.status = 'approved'`,
    params: organization.params,
  }
}

function qualityQuery(context: PageContext, projection: 'ratings' | 'reviews' | 'issues', category: ReviewCategory | null): BatchQuery {
  const { organization, reviewScope, kind, locationId, range } = context
  const listing = listingScope(context, 'r.organization_id', 'r.product_id')
  const written = 'COALESCE(r.original_review_date, r.created_at)'
  const pictures = projection === 'issues' ? mediaPlacementsJsonSql({ organizationId: { sql: 'r.organization_id' }, ownerType: 'product',
    owners: { placementIds: `SELECT ${productCoverPlacementIdSql('r.organization_id', 'r.product_id')} AS id`, driveFromIds: true } }) : null
  const fields = {
    ratings: `r.product_id, ${category === null ? 'r.rating' : 'c.rating'}`,
    reviews: `r.id, r.author_name, r.rating, r.title, r.content, r.private_feedback, COALESCE(p.name, bl.title) AS subject,
      b.starts_at, b.ends_at, b.timezone, b.product_session_id IS NULL AS stay, (SELECT u.image FROM user u WHERE u.id = r.user_id) AS image_url,
      (SELECT json_group_array(json_object('category', score.category, 'rating', score.rating))
        FROM review_category_ratings score WHERE score.review_id = r.id) AS categories
      ${category === null ? '' : ', c.rating AS category_rating'}`,
    issues: `r.id, r.author_name, r.rating, r.content, r.product_id, COALESCE(p.name, bl.title) AS subject, b.starts_at, b.ends_at, b.timezone, b.product_session_id IS NULL AS stay, ${pictures?.query} AS pictures`,
  }
  const list = projection === 'reviews' || projection === 'issues'
  return {
    query: `SELECT ${fields[projection]}, ${written} AS written_at FROM reviews r
      ${category !== null ? 'JOIN review_category_ratings c ON c.review_id = r.id' : ''}
      ${list || kind !== 'all' ? 'LEFT JOIN products p ON p.organization_id = r.organization_id AND p.id = r.product_id' : ''}
      ${list ? `LEFT JOIN business_locations bl ON bl.organization_id = r.organization_id AND bl.id = r.location_id
        LEFT JOIN bookings b ON b.organization_id = r.organization_id AND b.id = r.booking_id` : ''}
      WHERE r.organization_id = ${organization.sql} AND ${written} >= ? AND ${written} < ?
        AND r.status = 'approved'
        ${projection === 'issues' ? "AND r.rating < 5 AND EXISTS (SELECT 1 FROM organization o WHERE o.id = r.organization_id AND o.vertical IS NOT 'agency')" : ''}
        ${category !== null ? 'AND c.category = ?' : ''}
        ${kind !== 'all' ? 'AND p.kind = ?' : ''}
        ${locationId ? 'AND r.location_id = ?' : ''}
        ${listing.sql}
        ${reviewScope ? `AND ${reviewScope.sql}` : ''}
      ${list ? `ORDER BY ${category !== null ? 'c.rating, ' : ''}${written} DESC, r.id` : ''}`,
    params: [...(pictures?.params ?? []), ...organization.params, addLocalDays(projection === 'ratings' ? range.previousStartDate : range.startDate, -1), addLocalDays(range.endDate, 2),
      ...(category === null ? [] : [category]), ...(kind !== 'all' ? [kind] : []), ...(locationId ? [locationId] : []), ...listing.params, ...(reviewScope?.params ?? [])],
  }
}

function reviewDay(row: Row, timezone: string) {
  const writtenAt = String(row.written_at)
  return writtenAt.length === 10 ? writtenAt : localDateAt(new Date(writtenAt), timezone)
}

/** The days of the stay a review is of, or the day any other visit began, with the year; null for a review of no booking. */
function visitDates(row: Row, locale: string) {
  if (!text(row.starts_at) || !text(row.ends_at)) return null
  const start = bookingDay(String(row.starts_at), String(row.timezone))
  if (!row.stay) return formatCalendarDate(start, locale)
  const end = bookingDay(String(row.ends_at), String(row.timezone))
  const format = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', year: 'numeric', calendar: 'gregory', timeZone: 'UTC' })
  return format.formatRange(new Date(`${start}T00:00:00Z`), new Date(`${end}T00:00:00Z`)).replace(/[\u2009\u202f]/g, ' ')
}

const meanRating = (reviews: ReadonlyArray<{ rating: number }>) => reviews.length ? reviews.reduce((sum, review) => sum + review.rating, 0) / reviews.length : null

function categoryAverages(scores: ReadonlyArray<{ category: unknown; rating: number }>, locale: string): CategoryAverage[] {
  const show = formatter('category_rating', null, locale)
  return INSIGHTS_CATEGORY_PAGES.flatMap(({ id, category }) => {
    const value = meanRating(scores.filter(score => score.category === category))
    return value === null ? [] : [{ page: id, key: category, label: reviewCategoryLabel(category, locale), display: show(value) }]
  })
}

function pageReadPlan(context: PageContext, overview = false): PageReadPlan {
  if (context.definition.section !== 'quality') return PAGE_READS[context.definition.id as Exclude<InsightsStoredPageId, `quality/${string}`>](context, overview)
  const category = 'category' in context.definition ? context.definition.category : null
  return {
    queries: [qualityQuery(context, 'ratings', category), qualityQuery(context, overview ? 'issues' : 'reviews', category)],
    read([rows, details]: Row[][]): PageRead {
      const { reader } = context
      const { locale } = reader
      const day = overview ? undefined : days(context)
      const period = day ?? new Set(context.dates)
      const ratings = rows!.map(row => ({ date: reviewDay(row, reader.timezone), rating: num(row.rating), product_id: text(row.product_id) }))
      const rated = ratings.filter(review => period.has(review.date))
      const value = meanRating(rated)
      const five = rated.filter(review => review.rating === 5).length
      const at = (review: { date: string }) => review.date
      const fiveStar = (group: typeof rated) => percent(group.filter(review => review.rating === 5).length, group.length)
      const homes = overview ? undefined : new Map((context.business.homes ?? []).map(home => [home.id, home.name]))
      const categoryName = category === null ? undefined : category === 'location' || category === 'value'
        ? reviewCategoryLabel(category, locale) : platformText(locale, `cms.insights_review_category_${category}`)
      const rating: Metric = {
        key: category ?? 'overall_rating', label: category === null ? platformText(locale, 'cms.overall_rating') : pageTitle(context.definition.id, [], context.kind, locale),
        format: category === null ? 'rating' : 'category_rating',
        value, daily: day?.each(rated, at, meanRating),
      }
      const exact = new Intl.NumberFormat(locale)
      const reviews = (context.comparing ? [] : details!).flatMap(row => {
        const date = reviewDay(row, reader.timezone)
        if (!period.has(date)) return []
        const scores = overview ? [] : JSON.parse(String(row.categories)) as Array<{ category: ReviewCategory; rating: number }>
        const review = {
          id: String(row.id), author: text(row.author_name)?.trim() ? firstName(String(row.author_name)) : platformText(locale, unnamedReviewerKey(context.business.vertical)),
          image_url: text(row.image_url), rating: num(row.rating),
          rating_label: platformText(locale, 'site.reviews.stars_aria', { rating: num(row.rating) }),
          line: [visitDates(row, locale) ?? formatCalendarDate(date, locale), text(row.subject)].filter(Boolean).join(' • '),
          categories: scores.map(score => `${reviewCategoryLabel(score.category, locale)} ${exact.format(score.rating)}`).join(' · ') || null,
          title: text(row.title), content: text(row.content), private_feedback: text(row.private_feedback),
          ...(overview ? { image: mediaStillUrl(groupMediaPlacements(JSON.parse(String(row.pictures)) as unknown[]).get(String(row.product_id))?.[0]) } : {}),
          ...(category === null ? {} : { category_rating: exact.format(num(row.category_rating)) }),
        }
        return [{ review, scores }]
      })
      return {
        categoryAverages: overview || category !== null ? undefined : categoryAverages(reviews.flatMap(item => item.scores), locale),
        ratingCounts: { five, below: rated.length - five },
        metrics: [
          { key: 'five_star', label: categoryName ? platformText(locale, 'cms.insights_5_star_category_ratings', { category: categoryName })
            : platformText(locale, 'cms.insights_5_star_ratings'),
            format: 'percent', value: percent(five, rated.length),
            daily: day?.each(rated, at, fiveStar) },
          rating,
          category === null
            ? { key: 'reviews', label: platformText(locale, 'site_pages.reviews'), format: 'count', value: rated.length, ...day?.sum(rated, at, () => 1) }
            : { key: 'ratings', label: platformText(locale, 'cms.ratings'), format: 'count', value: rated.length || null },
        ],
        list: { kind: 'reviews', reviews: reviews.map(item => item.review), homes: homes?.size ? {
          heading: platformText(locale, 'cms.home'), columns: [{ label: platformText(locale, 'cms.insights_5_star_ratings'), format: 'percent' }], offerings: true,
          rows: byOffering(rated.flatMap(review => review.product_id && homes.has(review.product_id)
            ? [{ ...review, product_id: review.product_id, product_name: homes.get(review.product_id)! }] : []), group => [fiveStar(group)], filteredHomes(context)),
        } : undefined },
      }
    },
  }
}

const PAGE_READS: Record<Exclude<InsightsStoredPageId, `quality/${string}`>, (context: PageContext, overview: boolean) => PageReadPlan> = {
  'rates/occupancy-rate': (context, overview) => {
    const { locationId } = context
    const { previousStartDate, previousEndDate, startDate, endDate } = context.range
    const separated = context.compare === 'last_year' && previousEndDate < startDate
    const dates = separated ? [previousStartDate, previousEndDate, startDate, endDate] : [previousStartDate, endDate]
    const dateWindow = separated ? '(n.date BETWEEN ? AND ? OR n.date BETWEEN ? AND ?)' : 'n.date BETWEEN ? AND ?'
    const inventory = listingScope(context, 'p.organization_id', 'p.id')
    // A home in no unit reads its own nights, as before units; a home in a unit also reads the nights of the other homes in it.
    const unitHome = `JOIN product_stay_configs night_home ON night_home.organization_id = n.organization_id AND night_home.product_id = n.product_id
      JOIN product_stay_configs c ON c.organization_id = n.organization_id AND (c.product_id = n.product_id OR (night_home.unit_id IS NOT NULL AND c.unit_id = night_home.unit_id)) ${locationId ? 'AND c.location_id = ?' : ''}`
    const scope = listingScope(context, 'c.organization_id', 'c.product_id')
    const homeParams = locationId ? [locationId] : []
    const queries: BatchQuery[] = [
      {
        query: `SELECT COALESCE(c.unit_id, p.id) AS id, MIN(p.name) AS name, MIN(p.created_at) AS created_at FROM products p JOIN product_stay_configs c ON c.organization_id = p.organization_id AND c.product_id = p.id
          WHERE p.organization_id = ${context.organization.sql} AND p.kind = 'stay' AND p.active = 1 ${locationId ? 'AND c.location_id = ?' : ''} ${inventory.sql} GROUP BY COALESCE(c.unit_id, p.id)`,
        params: [...context.organization.params, ...homeParams, ...inventory.params]
      },
      // stay_nights holds each reservation's nights once, on the home it is on; a merged home's reservations moved there with it.
      // Homes sharing a unit count as one home: a night booked or blocked on any of them is the unit's, under any of its homes' filters.
      {
        query: `SELECT COALESCE(c.unit_id, n.product_id) AS product_id, n.date FROM stay_nights n ${unitHome}
          WHERE n.organization_id = ${context.organization.sql} AND ${dateWindow} ${scope.sql}`,
        params: [...homeParams, ...context.organization.params, ...dates, ...scope.params]
      },
      {
        query: `SELECT COALESCE(c.unit_id, n.product_id) AS product_id, n.date FROM product_nights n ${unitHome} WHERE n.organization_id = ${context.organization.sql} AND ${dateWindow} AND ${stayNightClosedSql('n', true)}
          AND (night_home.unit_id IS NULL OR (${stayNightClosedSql('n')} AND EXISTS (SELECT 1 FROM products present WHERE present.organization_id = n.organization_id AND present.id = n.product_id AND ${presentProductSql('present')}))) ${scope.sql}`,
        params: [...homeParams, ...context.organization.params, ...dates, ...scope.params]
      },
    ]
    return {
      queries,
      read(results: Row[][]): PageRead {
        const [homes, held, closed] = results
        // Each active home is in the inventory from the day it was added, or from its first booked night when its bookings came with it.
        const booked = new Set(held!.map(row => `${row.product_id} ${row.date}`))
        const since = new Map(homes!.map(row => [String(row.id), localDateAt(new Date(String(row.created_at)), context.reader.timezone)]))
        for (const row of held!) {
          const added = since.get(String(row.product_id))
          if (added && String(row.date) < added) since.set(String(row.product_id), String(row.date))
        }
        const blocked = new Set(closed!.map(row => `${row.product_id} ${row.date}`).filter(key => !booked.has(key)))
        const nights = homes!.flatMap(row => context.dates.filter(date => date >= since.get(String(row.id))!)
          .map(date => ({ product_id: String(row.id), product_name: String(row.name), date, key: `${row.id} ${date}` })))
        const open = nights.filter(night => !blocked.has(night.key))
        const unbooked = open.filter(night => !booked.has(night.key)).length
        const day = overview ? undefined : days(context)
        const rate = (group: typeof nights) => percent(group.filter(night => booked.has(night.key)).length, group.filter(night => !blocked.has(night.key)).length)
        return {
          metrics: [
            { key: 'occupancy', label: platformText(context.reader.locale, 'cms.insights_occupancy_rate'), format: 'percent', value: rate(nights), daily: day?.each(nights, night => night.date, rate) },
            { key: 'nights_booked', label: platformText(context.reader.locale, 'cms.insights_nights_booked'), format: 'nights', value: open.filter(night => booked.has(night.key)).length, ...day?.sum(nights, night => night.date, night => booked.has(night.key) ? 1 : 0) },
            { key: 'nights_blocked', label: platformText(context.reader.locale, 'cms.insights_nights_blocked'), format: 'nights', value: nights.length - open.length, ...day?.sum(nights, night => night.date, night => blocked.has(night.key) ? 1 : 0) },
            { key: 'nights_unbooked', label: platformText(context.reader.locale, 'cms.insights_unbooked_nights'), format: 'nights', value: unbooked,
              ...day?.sum(nights, night => night.date, night => booked.has(night.key) || blocked.has(night.key) ? 0 : 1) },
          ],
          list: overview ? null : {
            kind: 'rows', heading: platformText(context.reader.locale, 'cms.home'), columns: [{ label: platformText(context.reader.locale, 'cms.insights_occupancy'), format: 'percent' }, { label: platformText(context.reader.locale, 'cms.insights_nights_booked'), format: 'nights' }],
            offerings: true, rows: byOffering(nights, group => [rate(group), group.filter(night => booked.has(night.key)).length])
          },
        }
      },
    }
  },

  'rates/bookings': (context, overview) => {
    const queries: BatchQuery[] = [bookingsQuery(context, 'starts')]
    return {
      queries,
      read(results: Row[][]): PageRead {
        const [rows] = results
        const bookings = rows!.map(bookingRow).filter(inRange(context))
        const day = overview ? undefined : days(context)
        const confirmed = (group: BookingRow[]) => group.filter(row => row.status === 'confirmed').length
        const title = pageTitle('rates/bookings', context.business.booked.filter(booked => booked !== 'stay'), context.kind, context.reader.locale)
        return {
          metrics: [
            { key: 'confirmed', label: title, format: 'count', value: confirmed(bookings), ...day?.aggregate(bookings, startDay, confirmed) },
            { key: 'requested', label: platformText(context.reader.locale, 'cms.insights_requested'), format: 'count', value: bookings.length, ...day?.sum(bookings, startDay, () => 1) },
            { key: 'confirmed_share', label: platformText(context.reader.locale, 'cms.insights_confirmed_share'), format: 'percent', value: percent(confirmed(bookings), bookings.length), daily: day?.each(bookings, startDay, group => percent(confirmed(group), group.length)) },
          ],
          list: overview ? null : {
            kind: 'rows', heading: offeringsWord(context.business.booked, context.kind, context.reader.locale), columns: [{ label: platformText(context.reader.locale, 'cms.confirmed'), format: 'count' }, { label: platformText(context.reader.locale, 'cms.insights_requested'), format: 'count' }],
            offerings: true, rows: byOffering(bookings, group => [confirmed(group), group.length])
          },
        }
      },
    }
  },

  'rates/cancellation-rate': (context, overview) => {
    const queries: BatchQuery[] = [bookingsQuery(context, 'starts')]
    return {
      queries,
      read(results: Row[][]): PageRead {
        const [rows] = results
        const bookings = rows!.map(bookingRow).filter(inRange(context))
        const day = overview ? undefined : days(context)
        const cancelled = (group: BookingRow[]) => group.filter(row => row.status === 'cancelled').length
        return {
          metrics: [
            { key: 'cancellation_rate', label: platformText(context.reader.locale, 'cms.insights_cancellation_rate'), format: 'percent', value: percent(cancelled(bookings), bookings.length), daily: day?.each(bookings, startDay, group => percent(cancelled(group), group.length)) },
            { key: 'cancelled', label: platformText(context.reader.locale, 'cms.cancelled'), format: 'count', value: cancelled(bookings), ...day?.aggregate(bookings, startDay, cancelled) },
            { key: 'bookings', label: platformText(context.reader.locale, 'vertical.experience.page_kicker'), format: 'count', value: bookings.length, ...day?.sum(bookings, startDay, () => 1) },
          ],
          list: overview ? null : {
            kind: 'rows', heading: offeringsWord(context.business.booked, context.kind, context.reader.locale), columns: [{ label: platformText(context.reader.locale, 'cms.insights_cancellation_rate'), format: 'percent' }, { label: platformText(context.reader.locale, 'cms.cancelled'), format: 'count' }],
            offerings: true, rows: byOffering(bookings, group => [percent(cancelled(group), group.length), cancelled(group)])
          },
        }
      },
    }
  },

  'rates/length-of-stay': (context, overview) => {
    const queries: BatchQuery[] = [bookingsQuery(context, 'starts', "AND b.status = 'confirmed'")]
    return {
      queries,
      read(results: Row[][]): PageRead {
        const [rows] = results
        const stays = rows!.map(bookingRow).filter(inRange(context))
        const day = overview ? undefined : days(context)
        const mean = (group: BookingRow[]) => average(group.reduce((sum, row) => sum + nightsOf(row), 0), group.length)
        const longest = (group: BookingRow[]) => group.length ? Math.max(...group.map(nightsOf)) : null
        return {
          metrics: [
            { key: 'average_nights', label: platformText(context.reader.locale, 'cms.insights_length_of_stay'), format: 'nights', value: mean(stays), daily: day?.each(stays, startDay, mean) },
            { key: 'longest', label: platformText(context.reader.locale, 'cms.insights_longest_stay'), format: 'nights', value: longest(stays), daily: day?.each(stays, startDay, longest) },
          ],
          list: overview ? null : {
            kind: 'rows', heading: platformText(context.reader.locale, 'cms.home'), columns: [{ label: platformText(context.reader.locale, 'cms.insights_length_of_stay'), format: 'nights' }, { label: platformText(context.reader.locale, 'vertical.lodging.page_kicker'), format: 'count' }],
            offerings: true, rows: byOffering(stays, group => [mean(group), group.length])
          },
        }
      },
    }
  },

  'rates/party-size': (context, overview) => {
    const queries: BatchQuery[] = [bookingsQuery(context, 'starts', "AND b.status = 'confirmed'")]
    return {
      queries,
      read(results: Row[][]): PageRead {
        const [rows] = results
        const bookings = rows!.map(bookingRow).filter(inRange(context))
        const day = overview ? undefined : days(context)
        const mean = (group: BookingRow[]) => average(group.reduce((sum, row) => sum + row.party_size, 0), group.length)
        const largest = (group: BookingRow[]) => group.length ? Math.max(...group.map(row => row.party_size)) : null
        return {
          metrics: [
            { key: 'average_party', label: platformText(context.reader.locale, 'site.experience_detail.party_size'), format: 'people', value: mean(bookings), daily: day?.each(bookings, startDay, mean) },
            { key: 'largest_party', label: platformText(context.reader.locale, 'cms.insights_largest_party'), format: 'people', value: largest(bookings), daily: day?.each(bookings, startDay, largest) },
          ],
          list: overview ? null : {
            kind: 'rows', heading: offeringsWord(context.business.booked, context.kind, context.reader.locale), columns: [{ label: platformText(context.reader.locale, 'site.experience_detail.party_size'), format: 'people' }, { label: platformText(context.reader.locale, 'vertical.experience.page_kicker'), format: 'count' }],
            offerings: true, rows: byOffering(bookings, group => [mean(group), group.length])
          },
        }
      },
    }
  },

  'rates/nightly-rate': (context, overview) => {
    const scoped = Boolean(context.listings?.length)
    const bookings = bookingsQuery(context, 'starts', "AND b.status = 'confirmed'", scoped)
    const home = listingScope(context, 'b.organization_id', "COALESCE(segment.value ->> '$.product_id', b.product_id)")
    const queries: BatchQuery[] = [scoped ? {
      // Keep the whole allocation schedule, but emit only the segment rows selected in SQL.
      query: `SELECT b.*, segment.key AS segment_index FROM (${bookings.query}) b
        LEFT JOIN json_each(b.segments_json) segment WHERE 1 = 1 ${home.sql}`,
      params: [...bookings.params!, ...home.params],
    } : bookings]
    return {
      queries,
      read(results: Row[][]): PageRead {
        const [rows] = results
        const stays = rows!.map(result => {
          const row = bookingRow(result)
          if (result.segment_index == null) return row
          const shares = staySegmentShares(row.total_minor!, staySegmentsFrom(row.segments_json)!)
          const share = shares[num(result.segment_index)]!
          return { ...row, product_id: share.product_id, product_name: share.name, total_minor: share.amount, nights: share.nights }
        }).filter(inRange(context))
        const day = overview ? undefined : days(context)
        const income = (group: BookingRow[]) => group.reduce((sum, row) => sum + row.total_minor!, 0)
        const nightly = (group: BookingRow[]) => average(income(group), group.reduce((sum, row) => sum + nightsOf(row), 0), 0)
        return {
          currency: insightsCurrency(stays.map(row => row.currency!), context),
          metrics: [
            { key: 'nightly_rate', label: platformText(context.reader.locale, 'cms.insights_nightly_rate'), format: 'money', value: nightly(stays), daily: day?.each(stays, startDay, nightly) },
            { key: 'income', label: platformText(context.reader.locale, 'cms.booking_value'), format: 'money', value: income(stays), ...day?.aggregate(stays, startDay, income) },
          ],
          list: overview ? null : {
            kind: 'rows', heading: platformText(context.reader.locale, 'cms.home'), columns: [{ label: platformText(context.reader.locale, 'cms.insights_nightly_rate'), format: 'money' }, { label: platformText(context.reader.locale, 'cms.booking_value'), format: 'money' }],
            offerings: true, rows: byOffering(scoped ? stays : atEachHome(stays), group => [nightly(group), income(group)])
          },
        }
      },
    }
  },

  'rates/average-value': (context, overview) => {
    const prepared = bookingsWithIncome(context);
    return {
      queries: prepared.queries, read(results: Row[][]): PageRead {
        const wording = insightsWording(context.business.booked, context.kind, context.reader.locale)
        const averageLabel = wording.average_value
        const incomeLabel = wording.income
        const { bookings } = prepared.read(results)
        const received = (row: typeof bookings[number]) => (row.online_amount ?? 0) + (row.offline_amount ?? 0)
        const income = (group: typeof bookings) => group.reduce((sum, row) => sum + received(row), 0)
        const value = (group: typeof bookings) => average(income(group), group.filter(row => received(row) > 0).length, 0)
        const day = overview ? undefined : days(context)
        return {
          currency: insightsCurrency(bookings.flatMap(row => row.currencies), context),
          metrics: [
            { key: 'average_value', label: averageLabel, format: 'money', value: value(bookings), daily: day?.each(bookings, startDay, value) },
            { key: 'income', label: incomeLabel, format: 'money', value: income(bookings), ...day?.aggregate(bookings, startDay, income) },
          ],
          list: overview ? null : {
            kind: 'rows', heading: offeringsWord(context.business.booked, context.kind, context.reader.locale), columns: [{ label: averageLabel, format: 'money' }, { label: incomeLabel, format: 'money' }],
            offerings: true, rows: byOffering(bookings, group => [value(group), income(group)])
          },
        }

      }
    }
  },

  'rates/income-by-channel': (context) => {
    // An order is paid through Stripe like a booking but books no kind, so it counts as Direct, on the day it was paid, only with every kind shown.
    const orders: BatchQuery[] = context.kind === 'all' && !context.listings?.length ? [{
      query: `SELECT o.paid_at, p.currency, p.captured_amount - p.refunded_amount AS amount, p.refunded_amount AS refunded
        FROM orders o JOIN payments p ON p.organization_id = o.organization_id AND p.subject_type = 'order' AND p.subject_id = o.id
        WHERE o.organization_id = ${context.organization.sql} AND o.paid_at >= ? AND o.paid_at < ? ${context.locationId ? 'AND o.location_id = ?' : ''}`,
      params: [...context.organization.params, context.window.from, context.window.until, ...(context.locationId ? [context.locationId] : [])],
    }] : []
    const prepared = bookingsWithIncome(context, orders);
    return {
      queries: prepared.queries, read(results: Row[][]): PageRead {
        const { bookings, also: [paidOrders] } = prepared.read(results)
        const paid = (paidOrders ?? []).filter(row => context.dates.includes(localDateAt(new Date(String(row.paid_at)), context.reader.timezone)))
        const amounts = paid.map(row => ({ channel: 'direct', day: localDateAt(new Date(String(row.paid_at)), context.reader.timezone), amount: num(row.amount), refunded: num(row.refunded) }))
          .concat(bookings.flatMap(row => {
            const day = startDay(row)
            return [
              ...(row.online_amount === null ? [] : [{ channel: 'direct', day, amount: row.online_amount, refunded: row.online_refunded }]),
              ...(row.offline_amount === null ? [] : [{ channel: 'offline', day, amount: row.offline_amount, refunded: row.offline_refunded }]),
              ...(row.owner === 'channel' && row.status === 'confirmed' && row.total_minor !== null
                ? [{ channel: row.channel, day, amount: row.total_minor, refunded: 0 }] : []),
            ]
          }))
        const day = days(context)
        const total = (group: typeof amounts) => group.reduce((sum, row) => sum + row.amount, 0)
        const direct = amounts.filter(row => row.channel === 'direct')
        const channelLabels: Record<string, string> = { direct: platformText(context.reader.locale, 'cms.insights_direct'), offline: platformText(context.reader.locale, 'cms.insights_recorded_by_you'), ...CHANNEL_LABELS }
        const order = Object.keys(channelLabels)
        return {
          currency: insightsCurrency([...bookings.flatMap(row => [...row.currencies, ...row.owner === 'channel' && row.status === 'confirmed' && row.total_minor !== null ? [row.currency!] : []]), ...paid.map(row => String(row.currency))], context),
          metrics: [
            { key: 'income', label: platformText(context.reader.locale, 'cms.insights_income'), format: 'money', value: total(amounts), ...day.sum(amounts, row => row.day, row => row.amount) },
            { key: 'direct', label: platformText(context.reader.locale, 'cms.insights_direct'), format: 'money', value: total(direct), ...day.sum(direct, row => row.day, row => row.amount) },
            { key: 'refunded', label: platformText(context.reader.locale, 'cms.refunded'), format: 'money', value: amounts.reduce((sum, row) => sum + row.refunded, 0), ...day.sum(amounts, row => row.day, row => row.refunded) },
          ],
          list: {
            kind: 'rows', heading: platformText(context.reader.locale, 'cms.insights_channel'), columns: [{ label: platformText(context.reader.locale, 'cms.insights_income'), format: 'money' }],
            rows: order.filter(channel => amounts.some(row => row.channel === channel)).map(channel => ({ key: channel, label: channelLabels[channel]!, values: [total(amounts.filter(row => row.channel === channel))] }))
          },
        }

      }
    }
  },

  'rates/orders': (context) => {
    // Orders are read by the day they were paid, as the income pages read them; an order cancelled before Stripe captured anything is not a purchase; a refund stays on the order it refunds and its original source.
    const queries: BatchQuery[] = [{
      query: `SELECT o.id, o.buyer_user_id, o.location_id, o.paid_at, p.currency, p.captured_amount, p.refunded_amount,
          json_extract(p.price_snapshot_json, '$.checkout_origin') AS origin
        FROM orders o JOIN payments p ON p.organization_id = o.organization_id AND p.subject_type = 'order' AND p.subject_id = o.id
        WHERE o.organization_id = ${context.organization.sql} AND o.paid_at >= ? AND o.paid_at < ? AND p.captured_amount > 0 ${context.locationId ? 'AND o.location_id = ?' : ''}
        ORDER BY o.paid_at, o.id`,
      params: [...context.organization.params, context.window.from, context.window.until, ...(context.locationId ? [context.locationId] : [])],
    }]
    return {
      queries, read(results: Row[][]): PageRead {
        const locale = context.reader.locale
        const [rows] = results
        const paid = new Map<string, { id: string; buyer: string | null; location: string | null; day: string; currency: string; captured: number; refunded: number; origin: string | null }>()
        for (const row of rows!) {
          const day = localDateAt(new Date(String(row.paid_at)), context.reader.timezone)
          if (!context.dates.includes(day)) continue
          const id = String(row.id), currency = String(row.currency).toUpperCase(), existing = paid.get(id)
          if (existing && existing.currency !== currency) throw new Error(`Order ${id} was paid in more than one currency`)
          paid.set(id, {
            id, buyer: text(row.buyer_user_id), location: text(row.location_id), day, currency, origin: text(row.origin),
            captured: (existing?.captured ?? 0) + num(row.captured_amount), refunded: (existing?.refunded ?? 0) + num(row.refunded_amount),
          })
        }
        const currencies = [...new Set([...paid.values()].map(order => order.currency))].sort()
        const currency = context.currency ?? (currencies.includes(context.reader.defaultCurrency.toUpperCase()) ? context.reader.defaultCurrency.toUpperCase() : currencies[0] ?? context.reader.defaultCurrency.toUpperCase())
        const orders = [...paid.values()].filter(order => order.currency === currency)
        const day = days(context)
        const customers = (group: typeof orders) => new Set(group.flatMap(order => order.buyer ? [order.buyer] : [])).size
        const net = (group: typeof orders) => group.reduce((sum, order) => sum + order.captured - order.refunded, 0)
        const source = (order: (typeof orders)[number]) => {
          if (order.origin === null) return { key: '__unattributed', label: platformText(locale, 'cms.insights_unattributed') }
          const { touch } = conversionSnapshotAttribution(JSON.parse(order.origin) as ConversionOriginSnapshot, order.day)
          const channel = attributionChannelLabel(touch?.source ?? 'Direct', locale)
          const label = touch?.campaign ? `${channel} · ${touch.campaign}` : channel
          return { key: label, label }
        }
        const sources = new Map<string, { label: string; orders: typeof orders }>()
        for (const order of orders) {
          const { key, label } = source(order)
          const group = sources.get(key) ?? { label, orders: [] }
          group.orders.push(order)
          sources.set(key, group)
        }
        const row = (key: string, label: string, group: typeof orders) => ({ key, label, values: [group.length, net(group)] })
        const columns = [{ label: platformText(locale, 'cms.insights_orders'), format: 'count' as const }, { label: platformText(locale, 'cms.insights_net_collected'), format: 'money' as const }]
        return {
          currency, currencies,
          subtitle: platformText(locale, 'cms.insights_orders_by_the_day_they_were_paid_net_collected_is_captured_minus_refunds_not_profit_or_payout'),
          note: platformText(locale, 'cms.insights_orders_are_purchases_not_bookings_a_click_to_order_is_not_a_paid_purchase'),
          metrics: [
            { key: 'orders', label: platformText(locale, 'cms.insights_orders'), format: 'count', value: orders.length, ...day.sum(orders, order => order.day, () => 1) },
            { key: 'customers', label: platformText(locale, 'cms.insights_customers'), format: 'count', value: customers(orders), ...day.aggregate(orders, order => order.day, customers) },
            { key: 'captured', label: platformText(locale, 'cms.insights_captured'), format: 'money', value: orders.reduce((sum, order) => sum + order.captured, 0), ...day.sum(orders, order => order.day, order => order.captured) },
            { key: 'refunded', label: platformText(locale, 'cms.refunded'), format: 'money', value: orders.reduce((sum, order) => sum + order.refunded, 0), ...day.sum(orders, order => order.day, order => order.refunded) },
            { key: 'net_collected', label: platformText(locale, 'cms.insights_net_collected'), format: 'money', value: net(orders), ...day.sum(orders, order => order.day, order => order.captured - order.refunded) },
          ],
          list: {
            kind: 'rows', heading: platformText(locale, 'cms.insights_source_and_campaign'), columns,
            rows: [...sources.entries()].sort(([, a], [, b]) => b.orders.length - a.orders.length || a.label.localeCompare(b.label)).map(([key, group]) => row(key, group.label, group.orders)),
            also: context.business.locations.length > 1 ? [{
              heading: platformText(locale, 'vertical.restaurant.location'), columns,
              rows: context.business.locations.flatMap(location => { const group = orders.filter(order => order.location === location.id); return group.length ? [row(location.id, location.title, group)] : [] }),
            }] : [],
          },
        }
      },
    }
  },

  'conversion/booking-conversion': (context, overview) => {
    const kinds = pageKinds(context.definition, context.kind)
    const listing = listingScope(context, 'p.organization_id', 'p.id')
    const queries: BatchQuery[] = [
      // An offering's views are counted on its own page; a dish is not an offering here.
      {
        query: `SELECT s.date, (s.key ->> '$[1]') AS product_id, p.name AS product_name, CAST(s.payload_json ->> '$.page_views' AS INTEGER) AS views
          FROM analytics_summaries s JOIN products p ON p.organization_id = s.organization_id AND p.id = (s.key ->> '$[1]')
          WHERE s.organization_id = ${context.organization.sql} AND s.kind = 'dimension_day' AND s.date BETWEEN ? AND ? AND (s.key ->> '$[0]') = 'product' AND p.kind IN (SELECT value FROM json_each(?)) ${listing.sql}`,
        params: [...context.organization.params, context.range.previousStartDate, context.range.endDate, JSON.stringify(kinds), ...listing.params]
      },
      bookingsQuery(context, 'received', 'AND b.website_source IS NOT NULL'),
      // Clicks are detail metrics. The overview's booking conversion rate uses views and bookings.
      ...(!overview ? [{
        query: `SELECT o.vertical, s.date, s.key, CAST(s.payload_json ->> '$.page_views' AS INTEGER) AS clicks FROM organization o
          LEFT JOIN analytics_summaries s ON s.organization_id = o.id AND s.kind = 'dimension_day' AND s.date BETWEEN ? AND ? AND s.key IN (SELECT value FROM json_each(?))
          WHERE o.id = ${context.organization.sql}`,
        params: [context.range.previousStartDate, context.range.endDate, JSON.stringify([...new Set(INSIGHTS_CLICKS.flatMap(click => click.events.map(clickKey)))]), ...context.organization.params]
      }] : []),
    ]
    return {
      queries,
      read(results: Row[][]): PageRead {
        const [views, rows, clicked] = results
        const viewed = views!.filter(row => context.dates.includes(String(row.date))).map(row => ({ date: String(row.date), product_id: String(row.product_id), product_name: String(row.product_name), views: num(row.views), bookings: 0 }))
        const made = rows!.map(bookingRow).filter(row => context.dates.includes(receivedDay(context)(row))).map(row => ({ date: receivedDay(context)(row), product_id: row.product_id, product_name: row.product_name, views: 0, bookings: 1 }))
        const all = [...viewed, ...made]
        const sum = (group: typeof all, field: 'views' | 'bookings') => group.reduce((total, row) => total + row[field], 0)
        const day = overview ? undefined : days(context)
        const wording = insightsWording(context.business.booked, context.kind, context.reader.locale)
        // Clicks are counted on the detail page under All.
        const clickMetrics = day && context.kind === 'all' && !context.listings?.length
          ? INSIGHTS_CLICKS.filter(click => !click.verticals || (click.verticals as readonly string[]).includes(String(clicked![0]!.vertical))).map((click): Metric => {
            const keys = click.events.map(clickKey)
            const trend = day.sum(clicked!.filter(row => keys.includes(String(row.key))), row => String(row.date), row => num(row.clicks))
            return { key: click.key, label: platformText(context.reader.locale, click.label_key), format: 'count', value: trend.daily.reduce((total, count) => total + count, 0), ...trend }
          }) : []
        return {
          metrics: [
            { key: 'conversion', label: pageTitle('conversion/booking-conversion', context.business.booked, context.kind, context.reader.locale), format: 'percent', value: percent(sum(all, 'bookings'), sum(all, 'views')), daily: day?.each(all, row => row.date, group => percent(sum(group, 'bookings'), sum(group, 'views'))) },
            { key: 'views', label: wording.page_views, format: 'count', value: sum(all, 'views'), ...day?.sum(viewed, row => row.date, row => row.views) },
            { key: 'bookings', label: pageTitle('rates/bookings', context.business.booked, context.kind, context.reader.locale), format: 'count', value: sum(all, 'bookings'), ...day?.sum(made, row => row.date, row => row.bookings) },
            ...clickMetrics,
          ],
          list: overview ? null : {
            kind: 'rows', heading: offeringsWord(context.business.booked, context.kind, context.reader.locale), columns: [{ label: pageTitle('conversion/booking-conversion', context.business.booked, context.kind, context.reader.locale), format: 'percent' }, { label: platformText(context.reader.locale, 'cms.insights_page_views'), format: 'count' }, { label: pageTitle('rates/bookings', context.business.booked, context.kind, context.reader.locale), format: 'count' }],
            offerings: true, rows: byOffering(all, group => [percent(sum(group, 'bookings'), sum(group, 'views')), sum(group, 'views'), sum(group, 'bookings')])
          },
        }
      },
    }
  },

  'conversion/lead-time': (context, overview) => {
    const queries: BatchQuery[] = [bookingsQuery(context, 'received', 'AND b.website_source IS NOT NULL')]
    return {
      queries,
      read(results: Row[][]): PageRead {
        const [rows] = results
        const bookings = rows!.map(bookingRow).filter(row => context.dates.includes(receivedDay(context)(row)))
        // From the day the guest booked to the day the booking starts, both in the booking's own clock.
        const lead = (row: BookingRow) => dayDiff(localDateAt(new Date(row.created_at), row.timezone), startDay(row))
        const mean = (group: BookingRow[]) => average(group.reduce((sum, row) => sum + lead(row), 0), group.length)
        const soon = (group: BookingRow[]) => percent(group.filter(row => lead(row) < 3).length, group.length)
        const day = overview ? undefined : days(context)
        return {
          subtitle: platformText(context.reader.locale, 'cms.insights_website_bookings'),
          metrics: [
            { key: 'average_lead', label: platformText(context.reader.locale, 'cms.insights_lead_time'), format: 'days', value: mean(bookings), daily: day?.each(bookings, receivedDay(context), mean) },
            { key: 'within_3_days', label: platformText(context.reader.locale, 'cms.insights_booked_within_3_days'), format: 'percent', value: soon(bookings), daily: day?.each(bookings, receivedDay(context), soon) },
          ],
          list: overview ? null : {
            kind: 'rows', heading: offeringsWord(context.business.booked, context.kind, context.reader.locale), columns: [{ label: platformText(context.reader.locale, 'cms.insights_lead_time'), format: 'days' }, { label: platformText(context.reader.locale, 'vertical.experience.page_kicker'), format: 'count' }],
            offerings: true, rows: byOffering(bookings, group => [mean(group), group.length])
          },
        }
      },
    }
  },

  'conversion/returning': (context, overview) => {
    const queries: BatchQuery[] = [bookingsQuery(context, 'received', 'AND b.website_source IS NOT NULL')]
    return {
      queries,
      read(results: Row[][]): PageRead {
        const [rows] = results
        const bookings = rows!.map(bookingRow).filter(row => context.dates.includes(receivedDay(context)(row)))
        const returning = (group: BookingRow[]) => group.filter(row => row.returning === 1).length
        const day = overview ? undefined : days(context)
        const wording = insightsWording(context.business.booked, context.kind, context.reader.locale)
        return {
          subtitle: platformText(context.reader.locale, 'cms.insights_website_bookings'),
          metrics: [
            { key: 'returning_share', label: wording.returning, format: 'percent', value: percent(returning(bookings), bookings.length), daily: day?.each(bookings, receivedDay(context), group => percent(returning(group), group.length)) },
            { key: 'returning', label: wording.returning_bookings, format: 'count', value: returning(bookings), ...day?.aggregate(bookings, receivedDay(context), returning) },
          ],
          list: overview ? null : {
            kind: 'rows', heading: offeringsWord(context.business.booked, context.kind, context.reader.locale), columns: [{ label: wording.returning, format: 'percent' }, { label: platformText(context.reader.locale, 'vertical.experience.page_kicker'), format: 'count' }],
            offerings: true, rows: byOffering(bookings, group => [percent(returning(group), group.length), group.length])
          },
        }
      },
    }
  },

  'conversion/page-views': (context, overview) => {
    const { range } = context
    const listing = listingScope(context, 's.organization_id', "(s.key ->> '$[1]')")
    const queries: BatchQuery[] = [
      {
        query: `WITH workspace AS (SELECT ${context.organization.sql} AS id)
          SELECT date, CAST(payload_json ->> '$.page_views' AS INTEGER) AS views, NULL AS submitted_at
          FROM analytics_summaries s WHERE organization_id = (SELECT id FROM workspace) AND date BETWEEN ? AND ?
          ${listing.sql ? `AND kind = 'dimension_day' AND (key ->> '$[0]') = 'product' ${listing.sql}` : "AND kind = 'organization_day' AND key = ''"}
          UNION ALL
          SELECT NULL, NULL, e.created_at FROM analytics_events e JOIN organization o ON o.id = e.organization_id
          WHERE e.organization_id = (SELECT id FROM workspace) AND o.vertical = 'agency'
            AND e.kind = 'conversion' AND e.payload_json ->> '$.event_name' = 'contact_submit'
            AND e.created_at >= ? AND e.created_at < ?`,
        params: [...context.organization.params, range.previousStartDate, range.endDate, ...listing.params, context.window.from, context.window.until]
      },
    ]
    return {
      queries,
      read([current]: Row[][]): PageRead {
        // The overview's page-view and agency contact totals come from these series.
        const day = days(context)
        const trend = day.sum(current!.filter(row => row.date), row => String(row.date), row => num(row.views))
        const agency = context.business.vertical === 'agency'
        const viewed = (date: string) => current!.filter(row => row.date === date).reduce((sum, row) => sum + num(row.views), 0)
        const contacted = current!.filter(row => row.submitted_at).map(row => localDateAt(new Date(String(row.submitted_at)), context.reader.timezone))
        const contacts = day.sum(contacted, date => date, () => 1)
        const contactLabel = platformText(context.reader.locale, 'cms.contact_form_submissions')
        const total = trend.daily.reduce((sum, views) => sum + views, 0)
        const before = current!.filter(row => String(row.date) >= context.range.previousStartDate && String(row.date) <= context.range.previousEndDate).reduce((sum, row) => sum + num(row.views), 0)
        return {
          metrics: [
            { key: 'page_views', label: platformText(context.reader.locale, 'cms.insights_page_views'), format: 'count', value: total, ...trend },
            ...(agency ? [{ key: 'contact_submissions', label: contactLabel, format: 'count' as const, value: contacts.daily.reduce((sum, value) => sum + value, 0), ...contacts }] : []),
            { key: 'change', label: platformText(context.reader.locale, 'cms.insights_change'), format: 'percent', value: context.compare !== 'none' && before ? Math.round((total - before) / before * 1000) / 10 : null },
          ],
          list: overview ? null : {
            kind: 'rows', heading: platformText(context.reader.locale, 'cms.insights_day'), columns: [{ label: platformText(context.reader.locale, 'cms.insights_page_views'), format: 'count' }, ...(agency ? [{ label: contactLabel, format: 'count' as const }] : [])],
            rows: context.dates.map(date => ({ key: date, label: formatCalendarDate(date, context.reader.locale), values: [viewed(date), ...(agency ? [contacted.filter(day => day === date).length] : [])] })).reverse()
          },
        }
      },
    }
  },

  'conversion/top-pages': (context) => {
    const listing = listingScope(context, 'e.organization_id', "(e.payload_json ->> '$.product_id')")
    const queries: BatchQuery[] = [listing.sql ? {
      query: `SELECT e.page_path AS key, e.created_at, COUNT(*) AS views FROM analytics_events e
        WHERE e.organization_id = ${context.organization.sql} AND e.kind = 'pageview' AND e.page_path IS NOT NULL
          AND e.created_at >= ? AND e.created_at < ? ${listing.sql}
        GROUP BY e.page_path, e.created_at`,
      params: [...context.organization.params, context.window.from, context.window.until, ...listing.params],
    } : {
      query: `SELECT key, date, CAST(payload_json ->> '$.page_views' AS INTEGER) AS views
      FROM analytics_summaries WHERE organization_id = ${context.organization.sql} AND kind = 'page_day' AND date BETWEEN ? AND ?`,
      params: [...context.organization.params, context.range.previousStartDate, context.range.endDate]
    }]
    return {
      queries, read([rows]: Row[][]): PageRead {
        const current = rows!.map((row): Row => ({ ...row, date: listing.sql
          ? localDateAt(new Date(String(row.created_at)), context.reader.timezone) : String(row.date) }))
          .filter(row => context.dates.includes(String(row.date)) && num(row.views) > 0)
        const totals = new Map<string, number>()
        for (const row of current) totals.set(String(row.key), (totals.get(String(row.key)) ?? 0) + num(row.views))
        const pages = [...totals].map(([key, views]) => ({ key, views })).sort((a, b) => b.views - a.views || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
        const day = days(context)
        const total = pages.reduce((sum, page) => sum + page.views, 0), top = pages[0]
        return {
          metrics: [
            { key: 'page_views', label: platformText(context.reader.locale, 'cms.insights_page_views'), format: 'count', value: total, ...day.sum(current, row => String(row.date), row => num(row.views)) },
            { key: 'pages_viewed', label: platformText(context.reader.locale, 'cms.insights_pages_viewed'), format: 'count', value: pages.length, ...day.aggregate(current, row => String(row.date), group => new Set(group.map(row => row.key)).size) },
            { key: 'most_viewed', label: platformText(context.reader.locale, 'cms.insights_most_viewed'), format: 'text', value: top?.views ?? null, text: top?.key ?? null },
          ],
          list: { kind: 'rows', heading: platformText(context.reader.locale, 'cms.page'), columns: [{ label: platformText(context.reader.locale, 'cms.insights_page_views'), format: 'count' }], rows: pages.slice(0, 100).map(page => ({ key: page.key, label: page.key, values: [page.views] })) },
        }
      }
    }
  },

  'conversion/sources': (context) => {
    const { range } = context
    const listing = listingScope(context, 'e.organization_id', "(e.payload_json ->> '$.product_id')")
    const queries: BatchQuery[] = [
      // The stored event identifies a session's landing listing and the touch on that pageview.
      listing.sql ? {
        query: `SELECT e.created_at, e.payload_json ->> '$.attribution.source' AS source,
            e.payload_json ->> '$.attribution.medium' AS medium, 1 AS visits FROM analytics_events e
          WHERE e.organization_id = ${context.organization.sql} AND e.kind = 'pageview'
            AND e.created_at >= ? AND e.created_at < ? ${listing.sql}
            AND NOT EXISTS (SELECT 1 FROM analytics_events first
              WHERE first.organization_id = e.organization_id AND first.kind = 'pageview'
                AND first.session_id = e.session_id AND first.rowid < e.rowid)`,
        params: [...context.organization.params, context.window.from, context.window.until, ...listing.params],
      } : {
        query: `SELECT date, (key ->> '$[1]') AS source, CAST(payload_json ->> '$.page_views' AS INTEGER) AS visits FROM analytics_summaries
          WHERE organization_id = ${context.organization.sql} AND kind = 'dimension_day' AND date BETWEEN ? AND ? AND (key ->> '$[0]') = 'visit_source'`,
        params: [...context.organization.params, range.previousStartDate, range.endDate]
      },
      bookingsQuery(context, 'received', 'AND b.website_source IS NOT NULL'),
    ]
    return {
      queries,
      read(results: Row[][]): PageRead {
        const [visits, rows] = results
        // Where website visitors came from, and the bookings those visits made. A booking with no recorded visit is not a website booking here.
        const facts = [
          ...visits!.map(row => ({ date: listing.sql ? localDateAt(new Date(String(row.created_at)), context.reader.timezone) : String(row.date),
            source: listing.sql ? attributionChannel(text(row.source) ?? 'Direct', text(row.medium) ?? '(none)') : String(row.source), visits: num(row.visits), bookings: 0, website: false })),
          ...rows!.map(bookingRow).map(row => ({ date: receivedDay(context)(row), source: row.website_source!, visits: 0, bookings: 1, website: true })),
        ].filter(row => context.dates.includes(row.date))
        const day = days(context)
        const sum = (group: typeof facts, field: 'visits' | 'bookings') => group.reduce((total, row) => total + row[field], 0)
        const website = facts.filter(row => row.website && row.bookings)
        const search = website.filter(row => row.source === 'Organic search')
        const order: string[] = [...ATTRIBUTION_CHANNELS]
        const sources = [...new Set(facts.map(row => row.source))].sort((a, b) => (order.indexOf(a) + 1 || order.length + 1) - (order.indexOf(b) + 1 || order.length + 1) || a.localeCompare(b))
        return {
          metrics: [
            { key: 'visits', label: platformText(context.reader.locale, 'cms.insights_visits'), format: 'count', value: sum(facts, 'visits'), ...day.sum(facts.filter(row => !row.website), row => row.date, row => row.visits) },
            { key: 'website_bookings', label: platformText(context.reader.locale, 'cms.insights_bookings_from_your_website'), format: 'count', value: website.length, ...day.sum(website, row => row.date, () => 1) },
            { key: 'search_bookings', label: platformText(context.reader.locale, 'cms.insights_bookings_from_search'), format: 'count', value: search.length, ...day.sum(search, row => row.date, () => 1) },
          ],
          list: {
            kind: 'rows', heading: platformText(context.reader.locale, 'cms.insights_source'), columns: [{ label: platformText(context.reader.locale, 'cms.insights_visits'), format: 'count' }, { label: platformText(context.reader.locale, 'vertical.experience.page_kicker'), format: 'count' }],
            rows: sources.map(source => { const group = facts.filter(row => row.source === source); return { key: source, label: attributionChannelLabel(source, context.reader.locale), values: [sum(group, 'visits'), sum(group, 'bookings')] } })
              .filter(row => row.values.some(value => value))
          },
        }
      },
    }
  },
}

/** Each Marketing page's provider connection, its cards, and the words for a page with no connection. */
const MARKETING: Record<keyof typeof MARKETING_READS, { provider: 'instagram' | 'google_ads' | 'meta_ads' | 'youtube'; plan?: string; settings: string; to: string; missing: string; connected: string; cards: Array<{ key: string; label: string }> }> = {
  'marketing/instagram': { provider: 'instagram', plan: 'cms.insights_instagram_insights_require_the_growth_plan', settings: 'cms.insights_instagram_settings', to: 'integrations/instagram',
    missing: 'cms.insights_no_instagram_professional_account_is_connected_connect_one_in_settings_integrations_instagram', connected: 'cms.insights_username_instagram_reports_its_numbers_up_to_48_hours_late',
    cards: [{ key: 'posts', label: 'cms.insights_posts_published' }, { key: 'reach', label: 'cms.insights_accounts_reached' }, { key: 'views', label: 'cms.insights_views' }] },
  'marketing/google-ads': { provider: 'google_ads', settings: 'cms.insights_google_ads_settings', to: 'integrations/google-ads',
    missing: 'cms.insights_no_google_ads_account_is_connected_connect_one_in_menu_integrations_google_ads', connected: 'cms.insights_name_spend_is_as_google_ads_reports_it',
    cards: [{ key: 'spend', label: 'cms.insights_spend' }, { key: 'clicks', label: 'cms.insights_clicks' }, { key: 'conversions', label: 'cms.insights_conversions' }] },
  'marketing/meta-ads': { provider: 'meta_ads', settings: 'cms.insights_meta_ads_settings', to: 'integrations/meta-ads',
    missing: 'cms.insights_no_meta_ad_account_is_connected_connect_one_in_menu_integrations_meta_ads', connected: 'cms.insights_name_spend_is_as_meta_reports_it',
    cards: [{ key: 'spend', label: 'cms.insights_spend' }, { key: 'impressions', label: 'cms.insights_impressions' }, { key: 'reach', label: 'cms.insights_reach' },
      { key: 'clicks', label: 'cms.insights_clicks' }, { key: 'conversions', label: 'cms.insights_conversions' }] },
  'marketing/youtube': { provider: 'youtube', plan: 'cms.insights_youtube_requires_the_growth_plan', settings: 'cms.insights_youtube_settings', to: 'integrations/youtube',
    missing: 'cms.insights_youtube_is_not_connected_for_this_organization_connect_it_in_settings_connections_first', connected: 'cms.insights_channel_youtube_counts_days_in_pacific_time_and_reports_them_up_to_two_days_late',
    cards: [{ key: 'views', label: 'cms.insights_views' }, { key: 'minutes_watched', label: 'cms.insights_minutes_watched' }, { key: 'average_view_duration', label: 'cms.insights_average_view_duration' },
      { key: 'subscribers_gained', label: 'cms.insights_subscribers_gained' }, { key: 'subscribers_lost', label: 'cms.insights_subscribers_lost' }] },
}

/**
 * A Marketing page as it is drawn, from the stored connection in the page's batch: its title, the account it reads and its cards waiting for
 * their numbers. `values` is the page's own endpoint, which answers with the provider's read; the page requests it once drawn. A page with no
 * connection links to its settings.
 */
function prepareMarketingInsightsPage(db: DbClient, pageId: string, query: InsightsQuery, path: string, providerValues: boolean) {
  const { definition, kind, locationId, currency, compare, listings } = insightsFilters(pageId, query)
  const marketing = MARKETING[definition.id as keyof typeof MARKETING]
  const access = dashboardInsightsAccess(), now = new Date()
  // Instagram and YouTube read only on the Growth plan, which the page says before anything about the connection.
  const plan = prepareOrganizationPlan(access.organization, now)
  let reader: InsightsReader | undefined
  return {
    queries: [businessQuery(access.organization), reviewCategoryQuery(access.organization), ...(providerValues ? [] : [
      plan.query, { query: `SELECT target_name FROM organization_integrations WHERE organization_id = ${access.analyticsOrganization.sql} AND provider = ? AND status IS NOT 'setting_up'`, params: [marketing.provider] },
    ])],
    async read(resolved: InsightsReader, results: D1Result[], env?: CloudflareEnv) {
      reader = resolved
      if (!reader.analytics) throw new HTTPError({ statusCode: 403, message: 'Access denied', data: { code: 'FORBIDDEN', field: 'permissions' } })
      const range = comparisonRange(parseAnalyticsRange({ startDate: query.start_date || undefined, endDate: query.end_date || undefined, timeZone: reader.timezone, now }), compare)
      const [businessRows, categories, , connections] = results.map(rowsOf)
      const context: PageContext = { db, reader, organization: access.organization, reviewScope: null, definition, kind, locationId, currency, compare, listings, dates: range.dates, range,
        window: { from: localDateBounds(range.startDate, reader.timezone).start, until: localDateBounds(range.endDate, reader.timezone).end }, business: business(businessRows![0]!) }
      if (providerValues) {
        if (!env) throw new Error('Marketing values require the provider environment')
        return formatInsightsPage(context, await MARKETING_READS[definition.id as keyof typeof MARKETING_READS](env, context), categories!)
      }
      const planned = !marketing.plan || getPlanEntitlements(plan.read(results[2]!, reader.organizationId)).managed_service === true
      const connection = planned ? connections![0] as { target_name: string | null } | undefined : undefined
      const name = connection?.target_name ?? ''
      const t = (key: string, values?: Record<string, string>) => platformText(resolved.locale, key, values)
      return formatInsightsPage(context, connection
        ? { metrics: marketing.cards.map(card => ({ key: card.key, label: t(card.label), format: 'count' as const, value: null })), list: null,
            note: t(marketing.connected, { username: name, name, channel: name }), values: path }
        : { metrics: [], list: null, note: t(planned ? marketing.missing : marketing.plan!), action: { label: t(marketing.settings), to: `/dashboard/${reader.slug}/${marketing.to}` } }, categories!)
    },
  }
}

/** The Marketing pages, read from the provider as they open; a page that cannot be read says why and where to fix it. */
function providerTrend<Key extends string>(day: ReturnType<typeof days>, rows: Array<{ date: string } & Record<Key, number>>, key: Key) {
  const trend = day.sum(rows, row => row.date, row => row[key])
  return { ...trend, value: trend.daily.reduce((total, value) => total + value, 0) }
}

const marketingComparison = (context: PageContext) => context.compare === 'none' ? undefined
  : { startDate: context.range.previousStartDate, endDate: context.range.previousEndDate }

const MARKETING_READS: Record<'marketing/instagram' | 'marketing/google-ads' | 'marketing/meta-ads' | 'marketing/youtube', (env: CloudflareEnv, context: PageContext) => Promise<PageRead>> = {
  'marketing/instagram': async (env, context) => {
    const page = await loadInstagramInsights(env, context.reader.organizationId, { startDate: context.range.startDate, endDate: context.range.endDate, locale: context.reader.locale, previous: marketingComparison(context) })
    if (page.status !== 'connected') return { metrics: [], list: null, note: page.message, action: { label: platformText(context.reader.locale, 'cms.insights_instagram_settings'), to: `/dashboard/${context.reader.slug}/integrations/instagram` } }
    return {
      note: platformText(context.reader.locale, 'cms.insights_username_instagram_reports_its_numbers_up_to_48_hours_late', { username: page.username }),
      metrics: [
        {
          key: 'posts', label: platformText(context.reader.locale, 'cms.insights_posts_published'), format: 'count', value: page.media.length,
          ...days(context).sum(page.media, post => localDateAt(new Date(post.postedAt), page.period.timezone), () => 1),
          previous: page.previous_posts && { value: page.previous_posts.length, ...days(context, true).sum(page.previous_posts, post => localDateAt(new Date(post), page.period.timezone), () => 1) }
        },
        { key: 'reach', label: platformText(context.reader.locale, 'cms.insights_accounts_reached'), format: 'count', value: page.account.reach },
        { key: 'views', label: platformText(context.reader.locale, 'cms.insights_views'), format: 'count', value: page.account.views },
      ],
      list: {
        kind: 'rows', heading: platformText(context.reader.locale, 'cms.post'), columns: [{ label: platformText(context.reader.locale, 'cms.insights_views'), format: 'count' }, { label: platformText(context.reader.locale, 'cms.insights_reach'), format: 'count' }],
        rows: page.media.map(post => ({ key: post.id, label: post.caption || platformText(context.reader.locale, 'cms.untitled_post'), values: [post.insights?.views ?? null, post.insights?.reach ?? null] }))
      },
    }
  },
  'marketing/google-ads': async (env, context) => {
    const page = await loadGoogleAdsInsights(env, context.reader.organizationId, { startDate: context.range.startDate, endDate: context.range.endDate, locale: context.reader.locale, previous: marketingComparison(context) })
    if (page.status !== 'connected') return { metrics: [], list: null, note: page.message, action: { label: platformText(context.reader.locale, 'cms.insights_google_ads_settings'), to: `/dashboard/${context.reader.slug}/integrations/google-ads` } }
    const previous = (field: 'costMicros' | 'clicks' | 'conversions') => page.previous_days && providerTrend(days(context, true), page.previous_days, field)
    const day = (field: 'costMicros' | 'clicks' | 'conversions') => days(context).sum(page.days, row => row.date, row => row[field])
    return {
      currency: page.customer.currency,
      note: platformText(context.reader.locale, 'cms.insights_name_spend_is_as_google_ads_reports_it', { name: page.customer.name }),
      metrics: [
        { key: 'spend', label: platformText(context.reader.locale, 'cms.insights_spend'), format: 'micros', value: page.totals.costMicros, ...day('costMicros'), previous: previous('costMicros') },
        { key: 'clicks', label: platformText(context.reader.locale, 'cms.insights_clicks'), format: 'count', value: page.totals.clicks, ...day('clicks'), previous: previous('clicks') },
        { key: 'conversions', label: platformText(context.reader.locale, 'cms.insights_conversions'), format: 'count', value: page.totals.conversions, ...day('conversions'), previous: previous('conversions') },
      ],
      list: {
        kind: 'rows', heading: platformText(context.reader.locale, 'cms.insights_campaign'), columns: [{ label: platformText(context.reader.locale, 'cms.insights_spend'), format: 'micros' }, { label: platformText(context.reader.locale, 'cms.insights_clicks'), format: 'count' }],
        rows: page.campaigns.map(campaign => ({ key: campaign.id, label: campaign.name, values: [campaign.costMicros, campaign.clicks] }))
      },
    }
  },
  'marketing/meta-ads': async (env, context) => {
    const range = (dates: { startDate: string; endDate: string }) => loadMetaAdsInsights(env, context.reader.organizationId, dates, context.reader.locale)
    const previousRange = marketingComparison(context)
    const [page, previous] = await Promise.all([range(context.range), previousRange ? range(previousRange) : undefined])
    if (page.status !== 'connected') return { metrics: [], list: null, note: page.message, action: { label: platformText(context.reader.locale, 'cms.insights_meta_ads_settings'), to: `/dashboard/${context.reader.slug}/integrations/meta-ads` } }
    const trend = (field: 'costMicros' | 'impressions' | 'clicks' | 'conversions') => ({
      ...days(context).sum(page.days, row => row.date, row => row[field]),
      previous: previous?.status === 'connected' ? providerTrend(days(context, true), previous.days, field) : undefined,
    })
    const t = (key: string) => platformText(context.reader.locale, key)
    return {
      currency: page.account.currency,
      note: platformText(context.reader.locale, 'cms.insights_name_spend_is_as_meta_reports_it', { name: page.name }),
      metrics: [
        { key: 'spend', label: t('cms.insights_spend'), format: 'micros', value: page.totals.costMicros, ...trend('costMicros') },
        { key: 'impressions', label: t('cms.insights_impressions'), format: 'count', value: page.totals.impressions, ...trend('impressions') },
        { key: 'reach', label: t('cms.insights_reach'), format: 'count', value: page.totals.reach },
        { key: 'clicks', label: t('cms.insights_clicks'), format: 'count', value: page.totals.clicks, ...trend('clicks') },
        { key: 'conversions', label: t('cms.insights_conversions'), format: 'count', value: page.totals.conversions, ...trend('conversions') },
      ],
      list: {
        kind: 'rows', heading: t('cms.insights_campaign'), columns: [{ label: t('cms.insights_spend'), format: 'micros' }, { label: t('cms.insights_impressions'), format: 'count' }, { label: t('cms.insights_clicks'), format: 'count' }],
        rows: page.campaigns.map(campaign => ({ key: campaign.id, label: campaign.name, values: [campaign.costMicros, campaign.impressions, campaign.clicks] })),
      },
    }
  },
  'marketing/youtube': async (env, context) => {
    let access: Awaited<ReturnType<typeof youtubeAccess>>
    try {
      access = await youtubeAccess(env, context.reader.organizationId, context.reader.locale)
    } catch (error) {
      // Not on the plan, not connected or not granted: the page says which and links to the connection.
      if (!HTTPError.isError(error) || ![403, 404, 409].includes(error.status)) throw error
      return { metrics: [], list: null, note: error.message, action: { label: platformText(context.reader.locale, 'cms.insights_youtube_settings'), to: `/dashboard/${context.reader.slug}/integrations/youtube` } }
    }
    const report = await channelReport(access.accessToken, access.channel_id, context.range.startDate, context.range.endDate,
      marketingComparison(context))
    const trend = (field: 'views' | 'estimated_minutes_watched' | 'subscribers_gained' | 'subscribers_lost') => ({
      daily: providerTrend(days(context), report.days, field).daily,
      has_data: report.days.length > 0,
      previous: report.previous_days && providerTrend(days(context, true), report.previous_days, field),
    })
    return {
      note: platformText(context.reader.locale, 'cms.insights_channel_youtube_counts_days_in_pacific_time_and_reports_them_up_to_two_days_late', { channel: access.channel_title }),
      metrics: [
        { key: 'views', label: platformText(context.reader.locale, 'cms.insights_views'), format: 'count', value: report.totals.views, ...trend('views') },
        { key: 'minutes_watched', label: platformText(context.reader.locale, 'cms.insights_minutes_watched'), format: 'count', value: report.totals.estimated_minutes_watched, ...trend('estimated_minutes_watched') },
        { key: 'average_view_duration', label: platformText(context.reader.locale, 'cms.insights_average_view_duration'), format: 'seconds', value: report.totals.average_view_duration },
        { key: 'subscribers_gained', label: platformText(context.reader.locale, 'cms.insights_subscribers_gained'), format: 'count', value: report.totals.subscribers_gained, ...trend('subscribers_gained') },
        { key: 'subscribers_lost', label: platformText(context.reader.locale, 'cms.insights_subscribers_lost'), format: 'count', value: report.totals.subscribers_lost, ...trend('subscribers_lost') },
      ],
      list: {
        kind: 'rows', heading: platformText(context.reader.locale, 'cms_metadata.registry.video_d534be'), columns: [{ label: platformText(context.reader.locale, 'cms.insights_views'), format: 'count' }, { label: platformText(context.reader.locale, 'cms.insights_minutes_watched'), format: 'count' }],
        rows: report.top_videos.map(video => ({ key: video.video_id, label: video.title ?? video.video_id, values: [video.views, video.estimated_minutes_watched] }))
      },
    }
  },
}

/**
 * An Insights document as a pane of the business's page, read in the page's batch: the overview, a stored page, or a Marketing page drawn from its
 * stored connection, whose provider numbers its `values` request reads after it is drawn.
 */
export function insightsPane(slug: string, db: DbClient, locale: string, pathname: string, query: URLSearchParams, providerValues = false): MemberPane<InsightsOverview | InsightsPage> | undefined {
  const value = (name: string) => query.get(name) ?? undefined
  if (pathname === '/api/dashboard/insights/overview') {
    const plan = prepareInsightsOverview(db, value('days'))
    return { slug, statements: plan.queries, read: async ({ organization, userId, rows }) => plan.read(await insightsReader(organization, userId, locale),
      await roleAllows({ organizationId: organization.id, role: organization.role, permissions: { task: ['assign'] } }),
      await roleAllows({ organizationId: organization.id, role: organization.role, permissions: { billing: ['read'] } }), rows) }
  }
  const page = /^\/api\/dashboard\/insights\/([^/]+)\/([^/]+)$/.exec(pathname)
  if (!page) return undefined
  const filters = Object.fromEntries(INSIGHTS_QUERY_KEYS.map(key => [key, value(key)]))
  const pageId = `${page[1]}/${page[2]}`
  if (insightsPage(pageId)?.section === 'marketing') {
    const plan = prepareMarketingInsightsPage(db, pageId, filters, query.size ? `${pathname}?${query}` : pathname, providerValues)
    return { slug, statements: plan.queries, read: async ({ organization, userId, rows, env }) => plan.read(await insightsReader(organization, userId, locale), rows, env) }
  }
  const plan = prepareStoredInsightsPage(db, pageId, filters)
  return { slug, statements: plan.queries, read: async ({ organization, userId, rows }) => plan.read(await insightsReader(organization, userId, locale), rows) }
}
