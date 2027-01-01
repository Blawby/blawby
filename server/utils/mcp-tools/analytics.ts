import type { McpToolDefinition } from './shared'
import { organizationTool } from './shared'
import { z } from 'zod'
import { insightsPageSchema } from '~/shared/insights-contract'
import { INSIGHTS_KINDS, INSIGHTS_STORED_PAGE_IDS } from '~/shared/insights-pages'
import type { McpExecutorContext } from './execution'
import { NOT_HANDLED, optionalString } from './execution'
import { readInsightsPage } from '~/server/domain/insights'
import { queryFirst } from '~/server/db'
import { HTTPError } from 'nitro'
import { integrationNotConnected, readIntegration } from '~/server/utils/organization-integrations'
import { linkedAccountAccessToken } from '~/server/utils/auth'
import { getGa4PropertyConfig, runGa4Report, type Ga4ReportInput } from '~/server/utils/google-analytics'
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
    description: 'Read one Insights page: its headline numbers, by day, and its list. kind narrows a page to one kind of booking the business sells. The orders page counts paid orders by the day they were paid; a click to order isn’t a purchase.',
    domain: 'analytics',
    minimumRole: 'admin',
    required: ['page'],
    inputSchema: {
      page: { type: 'string', enum: INSIGHTS_STORED_PAGE_IDS, description: 'The page, as section/page.' },
      kind: { type: 'string', enum: ['all', ...INSIGHTS_KINDS], description: 'Defaults to all. Not for page views, top pages or sources.' },
      location_id: { type: 'string', description: 'Only for rating, Bookings & rates, lead time and returning.' },
      currency: { type: 'string', description: 'Orders page only; defaults to the business currency.' },
      start_date: { type: 'string', description: 'Defaults to 29 days before end_date.' },
      end_date: { type: 'string', description: 'Inclusive; defaults to today.' },
    },
    outputSchema: z.toJSONSchema(insightsPageSchema),
  }),
  organizationTool({
    name: 'query_google_analytics', title: 'Query Google Analytics',
    description: 'Run a Google Analytics 4 report with GA4 dimension and metric names, over one to four date ranges.',
    domain: 'analytics',
    minimumRole: 'admin',
    required: ['date_ranges', 'metrics'],
    inputSchema: {
      date_ranges: { type: 'array', minItems: 1, maxItems: 4, items: { type: 'object', additionalProperties: false, required: ['start_date', 'end_date'], properties: {
        start_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' }, end_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
        name: { type: 'string', maxLength: 40, description: 'Each row names its range in dateRange.' },
      } }, description: 'Property time zone; two ranges compare.' },
      dimensions: { type: 'array', maxItems: 9, items: { type: 'string', pattern: '^[A-Za-z0-9_:]+$' }, description: 'GA4 API dimension names; never dateRange.' },
      metrics: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'string', pattern: '^[A-Za-z0-9_:]+$' }, description: 'GA4 API metric names.' },
      filters: { type: 'array', maxItems: 10, items: { type: 'object', additionalProperties: false, required: ['dimension', 'match', 'value'], properties: {
        dimension: { type: 'string', pattern: '^[A-Za-z0-9_:]+$' },
        match: { type: 'string', enum: ['EXACT', 'BEGINS_WITH', 'ENDS_WITH', 'CONTAINS', 'FULL_REGEXP'] },
        value: { type: 'string', maxLength: 500 },
      } }, description: 'All must match.' },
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
    name: 'get_google_analytics_config', title: 'Get Google Analytics settings',
    description: 'Read the connected Google Analytics 4 property: data streams, measurement IDs, key events and Google Ads links.',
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
    name: 'query_search_console', title: 'Query Search Console',
    description: 'Read Google Search clicks, impressions, CTR and position by query, page, country, device or date.',
    domain: 'analytics',
    minimumRole: 'admin',
    required: ['start_date', 'end_date'],
    inputSchema: {
      start_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Pacific Time.' },
      end_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Last day, inclusive.' },
      dimensions: { type: 'array', maxItems: 4, items: { type: 'string', enum: ['query', 'page', 'country', 'device', 'date', 'searchAppearance'] } },
      filters: { type: 'array', maxItems: 10, items: { type: 'object', additionalProperties: false, required: ['dimension', 'operator', 'expression'], properties: {
        dimension: { type: 'string', enum: ['query', 'page', 'country', 'device', 'searchAppearance'] },
        operator: { type: 'string', enum: ['equals', 'notEquals', 'contains', 'notContains', 'includingRegex', 'excludingRegex'] },
        expression: { type: 'string', maxLength: 4096 },
      } }, description: 'All must match.' },
      search_type: { type: 'string', enum: ['web', 'image', 'video', 'news', 'discover', 'googleNews'], description: 'Default web.' },
      data_state: { type: 'string', enum: ['final', 'all'], description: 'Default final.' },
      aggregation_type: { type: 'string', enum: ['auto', 'byPage', 'byProperty'], description: 'byProperty counts the site once per result; Google refuses it with a page dimension or page filter, so use auto or byPage there.' },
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
    description: 'List the connected channel’s videos, newest first, private and unlisted included.',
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
    description: 'Read a video on the connected channel: title, description, dates, duration, chapters and captions.',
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
    description: 'Read a video’s transcript, from its captions or YouTube’s automatic ones.',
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
  if (!integration?.account_id || !integration.target_id) {
    throw integrationNotConnected(provider)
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
    const args = ctx.args as { date_ranges: Array<{ start_date: string; end_date: string; name?: string }>; dimensions?: string[]; metrics: string[]; filters?: Ga4ReportInput['filters']; order_by?: { field: string; kind: 'metric' | 'dimension'; desc?: boolean }; limit?: number; offset?: number }
    if (args.dimensions?.includes('dateRange')) throw new HTTPError({ statusCode: 400, message: 'dateRange is not a dimension to ask for: with more than one date range, every row already names its range in dateRange. Remove it from dimensions.', data: { code: 'GA4_DATE_RANGE_DIMENSION' } })
    const { accessToken, target } = await googleReportAccess(ctx, 'google_analytics')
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
