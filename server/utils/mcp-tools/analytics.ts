import type { McpToolDefinition } from './shared'
import { organizationTool } from './shared'
import { z } from 'zod'
import { INSIGHTS_KINDS, INSIGHTS_PAGES, INSIGHTS_STORED_PAGE_IDS, insightsPageSchema } from '~/shared/insights'
import type { McpExecutorContext } from './execution'
import { NOT_HANDLED, optionalString } from './execution'
import { readInsightsPage } from '~/server/domain/insights'
import { queryAll, queryFirst } from '~/server/db'
import { HTTPError } from 'nitro'
import { readIntegration } from '~/server/utils/organization-integrations'
import { linkedAccountAccessToken } from '~/server/utils/auth'
import { getGa4PropertyConfig, runGa4RealtimeReport, runGa4Report, type Ga4ReportInput } from '~/server/utils/google-analytics'
import { reconcileZarazAnalytics } from '~/server/utils/zaraz-analytics'
import { querySearchAnalytics, type SearchAnalyticsInput } from '~/server/utils/google-search-console'
import { getTranscript, getVideo, listUploads, youtubeAccess } from '~/server/utils/youtube'

const string = { type: 'string' } as const
const nullableString = { type: ['string', 'null'] } as const
const youtubeVideo = {
  type: 'object',
  properties: {
    video_id: string, title: string, published_at: { type: 'string', description: 'ISO 8601 date-time.' },
    duration: { type: 'string', description: 'ISO 8601 duration, such as PT12M30S.' },
    privacy_status: { type: 'string', description: 'public, unlisted or private.' }, thumbnail_url: nullableString, url: string,
  },
  required: ['video_id', 'title', 'published_at', 'duration', 'privacy_status', 'thumbnail_url', 'url'],
} as const

export const ANALYTICS_TOOLS: McpToolDefinition[] = [
  organizationTool({
    name: 'get_organization_analytics',
    description: `Read one Insights page, as the dashboard shows it: its headline numbers, each one by day, and its list, every number written as the page shows it. A page that reads booked kinds is there only when the business books one of them (a business books a kind when it has a bookable offering of it); kind narrows to one the page reads. Pages by what they read: ${INSIGHTS_PAGES.filter(page => (INSIGHTS_STORED_PAGE_IDS as readonly string[]).includes(page.id)).map(page => `${page.id} (${'orders' in page ? 'orders, once the business has taken one' : 'category' in page ? 'reviews with this score in the selected dates and filters' : page.kinds ? page.kinds.join(', ') : 'every business'})`).join('; ')}. Booking conversion includes website clicks to book, call or order. The orders page counts paid orders by the day they were paid, with captured, refunded and net collected (captured minus refunds) per currency and by source and campaign; a click to order is not a paid purchase.`,
    domain: 'analytics',
    minimumRole: 'admin',
    required: ['page'],
    inputSchema: {
      page: { type: 'string', enum: INSIGHTS_STORED_PAGE_IDS, description: 'The page, as section/page.' },
      kind: { type: 'string', enum: ['all', ...INSIGHTS_KINDS], description: 'What is booked: stay, experience, service (consultations) or table, one the page reads and the business books. Default all. Not read by page views, top pages and sources.' },
      location_id: { type: 'string', description: 'One location. Read by rating, Bookings & rates, lead time and returning pages only.' },
      currency: { type: 'string', description: 'Three-letter currency code. Read by the orders page only, which never combines currencies; defaults to the business currency, or the one currency the range holds when the business has none in it.' },
      start_date: { type: 'string', description: 'Inclusive local start date in YYYY-MM-DD format. Defaults to 29 days before end_date.' },
      end_date: { type: 'string', description: 'Inclusive local end date in YYYY-MM-DD format. Defaults to today.' },
    },
    outputSchema: z.toJSONSchema(insightsPageSchema),
  }),
  organizationTool({
    name: 'query_google_analytics',
    description: 'Run a report on the connected Google Analytics 4 property: GA4 dimensions and metrics (such as date, landingPage, sessionSource, sessionMedium; activeUsers, sessions, screenPageViews, keyEvents) over one to four date ranges, with filters, ordering and paging. GA4 keeps history from before Blawby; use it for periods the business\'s own analytics do not cover.',
    domain: 'analytics',
    minimumRole: 'admin',
    required: ['date_ranges', 'metrics'],
    inputSchema: {
      date_ranges: { type: 'array', minItems: 1, maxItems: 4, items: { type: 'object', additionalProperties: false, required: ['start_date', 'end_date'], properties: {
        start_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, end_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
        name: { type: 'string', maxLength: 40, description: 'Names the range in the dateRange dimension GA4 adds when there is more than one.' },
      } }, description: 'Days in the property time zone. Two ranges compare periods, such as this October and last October.' },
      dimensions: { type: 'array', maxItems: 9, items: { type: 'string', pattern: '^[A-Za-z0-9_:]+$' }, description: 'GA4 API dimension names.' },
      metrics: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'string', pattern: '^[A-Za-z0-9_:]+$' }, description: 'GA4 API metric names.' },
      filters: { type: 'array', maxItems: 10, items: { type: 'object', additionalProperties: false, required: ['dimension', 'match', 'value'], properties: {
        dimension: { type: 'string', pattern: '^[A-Za-z0-9_:]+$' },
        match: { type: 'string', enum: ['EXACT', 'BEGINS_WITH', 'ENDS_WITH', 'CONTAINS', 'FULL_REGEXP'] },
        value: { type: 'string', maxLength: 500 },
      } }, description: 'Every filter must match.' },
      order_by: { type: 'object', additionalProperties: false, required: ['field', 'kind'], properties: {
        field: { type: 'string', pattern: '^[A-Za-z0-9_:]+$' }, kind: { type: 'string', enum: ['metric', 'dimension'] }, desc: { type: 'boolean', description: 'Default true.' },
      } },
      limit: { type: 'integer', minimum: 1, maximum: 10000, description: 'Rows per page (default 100).' },
      offset: { type: 'integer', minimum: 0, description: 'Rows to skip, for the next page.' },
    },
    outputSchema: {
      type: 'object',
      properties: {
        property_id: string, time_zone: string, currency: string,
        row_count: { type: 'integer', description: 'All rows the report has; page with offset.' },
        property_quota: { type: ['object', 'null'], description: 'GA4 tokens consumed and remaining for the property after this report.' },
        rows: { type: 'array', items: { type: 'object', properties: {
          dimensions: { type: 'object', additionalProperties: string }, metrics: { type: 'object', additionalProperties: { type: 'number' } },
        }, required: ['dimensions', 'metrics'] } },
      },
      required: ['property_id', 'time_zone', 'currency', 'row_count', 'property_quota', 'rows'],
    },
  }),
  organizationTool({
    name: 'query_google_analytics_realtime',
    description: 'Run a realtime report (last 30 minutes) on the connected Google Analytics 4 property for activeUsers, screenPageViews, eventCount or keyEvents by eventName, unifiedScreenName, country, platform or minutesAgo.',
    domain: 'analytics',
    minimumRole: 'admin',
    required: ['metrics'],
    inputSchema: {
      dimensions: { type: 'array', maxItems: 9, items: { type: 'string', pattern: '^[A-Za-z0-9_:]+$' } },
      metrics: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'string', pattern: '^[A-Za-z0-9_:]+$' } },
      filters: { type: 'array', maxItems: 10, items: { type: 'object', additionalProperties: false, required: ['dimension', 'match', 'value'], properties: {
        dimension: { type: 'string', pattern: '^[A-Za-z0-9_:]+$' },
        match: { type: 'string', enum: ['EXACT', 'BEGINS_WITH', 'ENDS_WITH', 'CONTAINS', 'FULL_REGEXP'] },
        value: { type: 'string', maxLength: 500 },
      } } },
      minute_ranges: { type: 'array', maxItems: 4, items: { type: 'object', additionalProperties: false, properties: {
        start_minutes_ago: { type: 'integer', minimum: 0, maximum: 29 },
        end_minutes_ago: { type: 'integer', minimum: 0, maximum: 29 },
        name: { type: 'string', maxLength: 40 },
      } } },
      limit: { type: 'integer', minimum: 1, maximum: 10000 },
    },
    outputSchema: {
      type: 'object',
      properties: {
        property_id: string,
        row_count: { type: 'integer' },
        property_quota: { type: ['object', 'null'] },
        rows: { type: 'array', items: { type: 'object', properties: {
          dimensions: { type: 'object', additionalProperties: string }, metrics: { type: 'object', additionalProperties: { type: 'number' } },
        }, required: ['dimensions', 'metrics'] } },
      },
      required: ['property_id', 'row_count', 'property_quota', 'rows'],
    },
  }),
  organizationTool({
    name: 'get_google_analytics_config',
    description: 'Inspect the connected Google Analytics 4 property configuration via Admin API: property metadata, web data streams (including measurement IDs), configured key events (conversions), Google Ads links and Blawby’s stored GA4 integration.',
    domain: 'analytics',
    minimumRole: 'admin',
    outputSchema: {
      type: 'object',
      properties: {
        integration: {
          type: 'object',
          properties: { property_id: string, property_name: nullableString, measurement_id: nullableString },
          required: ['property_id', 'property_name', 'measurement_id'],
        },
        property: {
          type: 'object',
          properties: { property_id: string, display_name: nullableString, time_zone: nullableString, currency_code: nullableString, industry_category: nullableString },
          required: ['property_id', 'display_name', 'time_zone', 'currency_code', 'industry_category'],
        },
        data_streams: { type: 'array', items: { type: 'object', properties: {
          stream_id: nullableString, display_name: nullableString, type: nullableString, measurement_id: nullableString, default_uri: nullableString,
        }, required: ['stream_id', 'display_name', 'type', 'measurement_id', 'default_uri'] } },
        key_events: { type: 'array', items: { type: 'object', properties: {
          event_name: nullableString, counting_method: nullableString, default_value: { type: ['number', 'null'] }, default_currency: nullableString, create_time: nullableString,
        }, required: ['event_name', 'counting_method', 'default_value', 'default_currency', 'create_time'] } },
        google_ads_links: { type: 'array', items: { type: 'object', properties: {
          resource_name: nullableString, customer_id: nullableString, ads_personalization_enabled: { type: ['boolean', 'null'] }, create_time: nullableString,
        }, required: ['resource_name', 'customer_id', 'ads_personalization_enabled', 'create_time'] } },
      },
      required: ['integration', 'property', 'data_streams', 'key_events', 'google_ads_links'],
    },
  }),
  organizationTool({
    name: 'reconcile_analytics_tracking',
    description: 'Reconcile Cloudflare Zaraz analytics triggers and host isolation for this organization, and return this organization’s configured measurement ID, active public hostnames and 7-day native GA4 delivery status summary.',
    domain: 'analytics',
    minimumRole: 'admin',
    outputSchema: {
      type: 'object',
      properties: {
        organization_id: string,
        measurement_id: nullableString,
        hostnames: { type: 'array', items: string },
        zaraz: { type: 'object', properties: { status: string, updated: { type: 'boolean' } }, required: ['status', 'updated'] },
        pageview_delivery_7d: { type: 'array', items: { type: 'object', properties: { status: string, count: { type: 'integer' } }, required: ['status', 'count'] } },
      },
      required: ['organization_id', 'measurement_id', 'hostnames', 'zaraz', 'pageview_delivery_7d'],
    },
  }),
  organizationTool({
    name: 'query_search_console',
    description: 'Read organic Google Search performance for the connected Search Console property: clicks, impressions, CTR and average position by query, page, country, device, date or search appearance, with filters and paging. final reads finished days only; all includes days Google is still finalizing.',
    domain: 'analytics',
    minimumRole: 'admin',
    required: ['start_date', 'end_date'],
    inputSchema: {
      start_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'First day (Pacific Time, as Search Console counts).' },
      end_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Last day, inclusive.' },
      dimensions: { type: 'array', maxItems: 4, items: { type: 'string', enum: ['query', 'page', 'country', 'device', 'date', 'searchAppearance'] } },
      filters: { type: 'array', maxItems: 10, items: { type: 'object', additionalProperties: false, required: ['dimension', 'operator', 'expression'], properties: {
        dimension: { type: 'string', enum: ['query', 'page', 'country', 'device', 'searchAppearance'] },
        operator: { type: 'string', enum: ['equals', 'notEquals', 'contains', 'notContains', 'includingRegex', 'excludingRegex'] },
        expression: { type: 'string', maxLength: 4096 },
      } }, description: 'Every filter must match.' },
      search_type: { type: 'string', enum: ['web', 'image', 'video', 'news', 'discover', 'googleNews'], description: 'Default web.' },
      data_state: { type: 'string', enum: ['final', 'all'], description: 'Default final.' },
      aggregation_type: { type: 'string', enum: ['auto', 'byPage', 'byProperty'], description: 'How results are counted: byPage counts each page; byProperty counts the site once per result. Default auto.' },
      limit: { type: 'integer', minimum: 1, maximum: 25000, description: 'Rows per page (default 1000).' },
      start_row: { type: 'integer', minimum: 0, description: 'Rows to skip, for the next page.' },
    },
    outputSchema: {
      type: 'object',
      properties: {
        site_url: string, start_date: string, end_date: string, data_state: string, aggregation: nullableString,
        time_zone: { type: 'string', description: 'Search Console counts days in Pacific Time.' },
        next_start_row: { type: ['integer', 'null'], description: 'Set when this page is full: pass it as start_row for more. Google also omits rare queries, so a last page is not every query.' },
        rows: { type: 'array', items: { type: 'object', properties: {
          keys: { type: 'object', additionalProperties: string }, clicks: { type: 'number' }, impressions: { type: 'number' },
          ctr: { type: 'number', description: 'Clicks per impression, 0 to 1.' }, position: { type: 'number', description: 'Average position, 1 is the top.' },
        }, required: ['keys', 'clicks', 'impressions', 'ctr', 'position'] } },
      },
      required: ['site_url', 'start_date', 'end_date', 'data_state', 'aggregation', 'time_zone', 'next_start_row', 'rows'],
    },
  }),
  organizationTool({
    name: 'list_youtube_videos',
    requiredEntitlement: 'managed_service',
    description: 'List the connected YouTube channel\'s uploads, newest first, including private and unlisted ones. Use get_youtube_video for a video\'s description, chapters and captions, and get_youtube_transcript for its words.',
    domain: 'analytics',
    minimumRole: 'admin',
    inputSchema: {
      limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Videos per page (default 25).' },
      page_token: { type: 'string', description: 'next_page_token from the previous page.' },
    },
    outputSchema: {
      type: 'object',
      properties: {
        channel_id: string,
        videos: { type: 'array', items: youtubeVideo },
        next_page_token: { ...nullableString, description: 'Pass as page_token for the next page; null on the last page.' },
      },
      required: ['channel_id', 'videos', 'next_page_token'],
    },
  }),
  organizationTool({
    name: 'get_youtube_video',
    requiredEntitlement: 'managed_service',
    description: 'Read one video on the connected YouTube channel: title, description, tags, publish date, duration, chapters (parsed from the description by YouTube\'s rule: lines starting with a timestamp, the first at 0:00, at least three) and its caption tracks. To fill an article\'s video block, write title, upload_date (published_at) and duration from here.',
    domain: 'analytics',
    minimumRole: 'admin',
    required: ['video_id'],
    inputSchema: { video_id: { type: 'string', pattern: '^[\\w-]{11}$', description: 'The YouTube video id.' } },
    outputSchema: {
      type: 'object',
      properties: {
        ...youtubeVideo.properties,
        description: string,
        tags: { type: 'array', items: string },
        chapters: { type: 'array', items: { type: 'object', properties: { time: { type: 'string', description: 'mm:ss, or h:mm:ss past an hour.' }, title: string }, required: ['time', 'title'] } },
        captions: { type: 'array', items: { type: 'object', properties: { caption_id: string, language: string, kind: { type: 'string', enum: ['standard', 'asr', 'forced'], description: 'forced: only the subtitles shown over foreign speech or on-screen text, never a transcript.' }, name: string }, required: ['caption_id', 'language', 'kind', 'name'] } },
      },
      required: [...youtubeVideo.required, 'description', 'tags', 'chapters', 'captions'],
    },
  }),
  organizationTool({
    name: 'get_youtube_transcript',
    requiredEntitlement: 'managed_service',
    description: 'Read a video\'s transcript as plain paragraphs, without timestamps: the owner\'s captions in the site\'s source language, else any of their captions, else YouTube\'s automatic (asr) captions.',
    domain: 'analytics',
    minimumRole: 'admin',
    required: ['video_id'],
    inputSchema: { video_id: { type: 'string', pattern: '^[\\w-]{11}$', description: 'The YouTube video id.' } },
    outputSchema: {
      type: 'object',
      properties: { video_id: string, language: string, kind: { type: 'string', enum: ['standard', 'asr'] }, text: string },
      required: ['video_id', 'language', 'kind', 'text'],
    },
  }),
]

/** The organization's connected Google property and a token Better Auth keeps for it. */
async function googleReportAccess(ctx: McpExecutorContext, provider: 'google_analytics' | 'google_search_console') {
  const integration = await readIntegration(ctx.organization.db, ctx.organization.organizationId, provider)
  const label = provider === 'google_analytics' ? 'Google Analytics' : 'Search Console'
  if (!integration?.account_id || !integration.target_id) {
    throw new HTTPError({ statusCode: 409, statusMessage: `${label} is not connected for this organization. Connect it in Settings -> Connections first.`, data: { code: 'INTEGRATION_NOT_CONNECTED' } })
  }
  const { accessToken } = await linkedAccountAccessToken(ctx.organization.env, integration.account_id)
  return { accessToken, target: integration.target_id }
}

export async function handleAnalyticsTools(ctx: McpExecutorContext): Promise<unknown> {
  if (ctx.toolName === 'list_youtube_videos' || ctx.toolName === 'get_youtube_video' || ctx.toolName === 'get_youtube_transcript') {
    const { accessToken, channel_id } = await youtubeAccess(ctx.organization.env, ctx.organization.organizationId)
    const args = ctx.args as { video_id?: string; limit?: number; page_token?: string }
    if (ctx.toolName === 'list_youtube_videos') return { channel_id, ...await listUploads(accessToken, channel_id, { limit: args.limit ?? 25, pageToken: args.page_token }) }
    if (ctx.toolName === 'get_youtube_video') return await getVideo(accessToken, channel_id, args.video_id!)
    const source = await queryFirst<{ locale: string }>(ctx.organization.db, 'SELECT locale FROM organization_locales WHERE organization_id = ? AND is_source = 1', [ctx.organization.organizationId])
    if (!source) throw new HTTPError({ statusCode: 409, message: 'This site has no source language.', data: { code: 'SOURCE_LOCALE_MISSING' } })
    return await getTranscript(accessToken, channel_id, args.video_id!, source.locale)
  }
  if (ctx.toolName === 'query_google_analytics') {
    const { accessToken, target } = await googleReportAccess(ctx, 'google_analytics')
    const args = ctx.args as { date_ranges: Array<{ start_date: string; end_date: string; name?: string }>; dimensions?: string[]; metrics: string[]; filters?: Ga4ReportInput['filters']; order_by?: { field: string; kind: 'metric' | 'dimension'; desc?: boolean }; limit?: number; offset?: number }
    const report = await runGa4Report(accessToken, target, {
      dateRanges: args.date_ranges.map(range => ({ startDate: range.start_date, endDate: range.end_date, ...(range.name ? { name: range.name } : {}) })),
      dimensions: args.dimensions ?? [],
      metrics: args.metrics,
      filters: args.filters ?? [],
      orderBy: args.order_by ? { field: args.order_by.field, kind: args.order_by.kind, desc: args.order_by.desc ?? true } : null,
      limit: args.limit ?? 100,
      offset: args.offset ?? 0,
    })
    return { property_id: target, time_zone: report.timeZone, currency: report.currencyCode, row_count: report.rowCount, property_quota: report.propertyQuota, rows: report.rows }
  }
  if (ctx.toolName === 'query_google_analytics_realtime') {
    const { accessToken, target } = await googleReportAccess(ctx, 'google_analytics')
    const args = ctx.args as { dimensions?: string[]; metrics: string[]; filters?: Ga4ReportInput['filters']; minute_ranges?: Array<{ start_minutes_ago?: number; end_minutes_ago?: number; name?: string }>; limit?: number }
    const report = await runGa4RealtimeReport(accessToken, target, {
      dimensions: args.dimensions ?? [],
      metrics: args.metrics,
      filters: args.filters ?? [],
      minuteRanges: args.minute_ranges?.map(r => ({ startMinutesAgo: r.start_minutes_ago, endMinutesAgo: r.end_minutes_ago, name: r.name })),
      limit: args.limit ?? 100,
    })
    return { property_id: target, row_count: report.rowCount, property_quota: report.propertyQuota, rows: report.rows }
  }
  if (ctx.toolName === 'get_google_analytics_config') {
    const integration = await readIntegration(ctx.organization.db, ctx.organization.organizationId, 'google_analytics')
    const { accessToken, target } = await googleReportAccess(ctx, 'google_analytics')
    const config = await getGa4PropertyConfig(accessToken, target)
    return {
      integration: {
        property_id: target,
        property_name: integration?.target_name ?? null,
        measurement_id: integration?.measurement_id ?? null,
      },
      ...config,
    }
  }
  if (ctx.toolName === 'reconcile_analytics_tracking') {
    const zaraz = await reconcileZarazAnalytics(ctx.organization.env, ctx.organization.db)
    const [integration, domains, delivery] = await Promise.all([
      readIntegration(ctx.organization.db, ctx.organization.organizationId, 'google_analytics'),
      queryAll<{ domain: string }>(ctx.organization.db, `SELECT domain FROM organization_domains WHERE organization_id = ? AND status = 'active' ORDER BY domain`, [ctx.organization.organizationId]),
      queryAll<{ status: string | null; count: number }>(ctx.organization.db, `
        SELECT COALESCE(json_extract(payload_json, '$.ga4_delivery.status'), 'unrecorded') AS status, COUNT(*) AS count
        FROM analytics_events
        WHERE organization_id = ? AND kind = 'pageview' AND created_at >= datetime('now', '-7 days')
        GROUP BY COALESCE(json_extract(payload_json, '$.ga4_delivery.status'), 'unrecorded')
        ORDER BY count DESC
      `, [ctx.organization.organizationId]),
    ])
    return {
      organization_id: ctx.organization.organizationId,
      measurement_id: integration?.measurement_id ?? null,
      hostnames: domains.map(row => row.domain.toLowerCase()),
      zaraz: { status: zaraz.status, updated: zaraz.updated },
      pageview_delivery_7d: delivery.map(row => ({ status: row.status ?? 'unrecorded', count: Number(row.count) })),
    }
  }
  if (ctx.toolName === 'query_search_console') {
    const { accessToken, target } = await googleReportAccess(ctx, 'google_search_console')
    const args = ctx.args as { start_date: string; end_date: string; dimensions?: SearchAnalyticsInput['dimensions']; filters?: SearchAnalyticsInput['filters']; search_type?: SearchAnalyticsInput['searchType']; data_state?: SearchAnalyticsInput['dataState']; aggregation_type?: SearchAnalyticsInput['aggregationType']; limit?: number; start_row?: number }
    const dataState = args.data_state ?? 'final'
    const rowLimit = args.limit ?? 1000
    const startRow = args.start_row ?? 0
    const result = await querySearchAnalytics(accessToken, target, {
      startDate: args.start_date, endDate: args.end_date, dimensions: args.dimensions ?? [], filters: args.filters ?? [],
      searchType: args.search_type ?? 'web', dataState, aggregationType: args.aggregation_type ?? 'auto', rowLimit, startRow,
    })
    return {
      site_url: target, start_date: args.start_date, end_date: args.end_date, data_state: dataState, aggregation: result.aggregationType,
      time_zone: 'America/Los_Angeles', next_start_row: result.rows.length === rowLimit ? startRow + rowLimit : null, rows: result.rows,
    }
  }
  if (ctx.toolName !== 'get_organization_analytics') return NOT_HANDLED
  const organization = await queryFirst<{ slug: string; timezone: string; default_currency: string }>(ctx.organization.db, 'SELECT slug, timezone, default_currency FROM organization WHERE id = ?', [ctx.organization.organizationId])
  if (!organization) throw new HTTPError({ statusCode: 404, statusMessage: 'Organization not found' })
  // The tool's minimum role reads analytics: every page, every visit.
  return await readInsightsPage(ctx.organization.db, {
    locale: 'en', organizationId: ctx.organization.organizationId, slug: organization.slug, timezone: organization.timezone, defaultCurrency: organization.default_currency, userId: '', analytics: true,
  }, String(ctx.args.page ?? ''), {
    kind: optionalString(ctx.args, 'kind') ?? undefined,
    location_id: optionalString(ctx.args, 'location_id') ?? undefined,
    currency: optionalString(ctx.args, 'currency') ?? undefined,
    start_date: optionalString(ctx.args, 'start_date') ?? undefined,
    end_date: optionalString(ctx.args, 'end_date') ?? undefined,
  }, ctx.organization.env)
}
