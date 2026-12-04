import { linkedAccountAccessToken, type CloudflareEnv } from './auth'
import { storeIntegration } from './organization-integrations'

/**
 * Google Analytics as a product of its own, over a Better Auth linked Google
 * account. This module owns the GA4 property the tenant picked, the
 * measurement id derived from it, and the `account_id` it was picked through;
 * the account and its tokens are Better Auth's.
 *
 * The measurement id is what Zaraz serves. There is one way to write it,
 * which is choosing a property here.
 */

export interface Ga4Property {
  account_name: string
  property_id: string
  property_name: string
}

const googleJson = async <T>(url: string, accessToken: string): Promise<T> => {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
  })
  if (!response.ok) {
    throw new Error(`${response.status} ${response.statusText}: ${(await response.text()).slice(0, 300)}`)
  }
  return (await response.json()) as T
}

/** The GA4 properties the connected account can read. */
export async function listGa4Properties(accessToken: string): Promise<Ga4Property[]> {
  const response = await googleJson<{
    accountSummaries?: Array<{
      account: string
      displayName: string
      propertySummaries?: Array<{ property: string; displayName: string }>
    }>
  }>('https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200', accessToken)

  const properties: Ga4Property[] = []
  for (const account of response.accountSummaries ?? []) {
    for (const property of account.propertySummaries ?? []) {
      properties.push({
        account_name: account.displayName,
        property_id: property.property.replace(/^properties\//, ''),
        property_name: property.displayName,
      })
    }
  }
  return properties
}

/**
 * The property's web data stream measurement id — what the page actually
 * needs, so the tenant is never asked to go and find a `G-XXXXXXX` themselves.
 */
export async function getGa4MeasurementId(accessToken: string, property_id: string): Promise<string | null> {
  const response = await googleJson<{ dataStreams?: Array<{ webStreamData?: { measurementId?: string } }> }>(
    `https://analyticsadmin.googleapis.com/v1beta/properties/${property_id}/dataStreams?pageSize=200`, accessToken,
  )
  for (const stream of response.dataStreams ?? []) {
    if (stream.webStreamData?.measurementId) return stream.webStreamData.measurementId
  }
  return null
}

/** Picks the property and resolves its measurement id in one step. */
export async function selectAnalyticsProperty(
  env: CloudflareEnv,
  organizationId: string,
  accountId: string,
  property_id: string,
  property_name: string,
  expected: { revision: string | null },
): Promise<string> {
  const { accessToken } = await linkedAccountAccessToken(env, accountId)
  const measurementId = await getGa4MeasurementId(accessToken, property_id)
  if (!measurementId) {
    throw new Error('That property has no web data stream, so there is no measurement ID to collect with.')
  }
  await storeIntegration(env.DB, organizationId, 'google_analytics', {
    account_id: accountId, target_id: property_id, target_name: property_name, measurement_id: measurementId,
  }, expected)
  return measurementId
}

type Ga4Filter = { dimension: string; match: 'EXACT' | 'BEGINS_WITH' | 'ENDS_WITH' | 'CONTAINS' | 'FULL_REGEXP'; value: string }

function buildGa4DimensionFilter(filters: readonly Ga4Filter[]) {
  if (!filters.length) return undefined
  return {
    andGroup: {
      expressions: filters.map(filter => ({
        filter: { fieldName: filter.dimension, stringFilter: { matchType: filter.match, value: filter.value } },
      })),
    },
  }
}

interface RawGa4ReportResponse {
  dimensionHeaders?: Array<{ name: string }>
  metricHeaders?: Array<{ name: string }>
  rows?: Array<{ dimensionValues?: Array<{ value?: string }>; metricValues?: Array<{ value?: string }> }>
  rowCount?: number
  metadata?: { timeZone?: string; currencyCode?: string }
  propertyQuota?: Record<string, { consumed?: number; remaining?: number }>
}

function parseGa4Rows(propertyId: string, data: RawGa4ReportResponse) {
  const dimensionNames = (data.dimensionHeaders ?? []).map(header => header.name)
  const metricNames = (data.metricHeaders ?? []).map(header => header.name)
  return (data.rows ?? []).map((row) => {
    const dimensions = dimensionNames.map(name => [name, row.dimensionValues?.[dimensionNames.indexOf(name)]?.value] as const)
    const metrics = metricNames.map(name => [name, Number(row.metricValues?.[metricNames.indexOf(name)]?.value)] as const)
    if (dimensions.some(([, value]) => typeof value !== 'string') || metrics.some(([, value]) => !Number.isFinite(value))) {
      throw new Error(`Google Analytics returned an incomplete row for property ${propertyId}`)
    }
    return { dimensions: Object.fromEntries(dimensions) as Record<string, string>, metrics: Object.fromEntries(metrics) }
  })
}

export interface Ga4ReportInput {
  dateRanges: Array<{ startDate: string; endDate: string; name?: string }>
  dimensions: string[]
  metrics: string[]
  /** Every filter must match: a dimension's value, compared as `match` says. */
  filters: Ga4Filter[]
  orderBy: { field: string; kind: 'metric' | 'dimension'; desc: boolean } | null
  limit: number
  offset: number
}

export interface Ga4Report {
  rows: Array<{ dimensions: Record<string, string>; metrics: Record<string, number> }>
  rowCount: number
  timeZone: string
  currencyCode: string
  /** GA4's token allowance for the property, as the report left it. */
  propertyQuota: Record<string, { consumed?: number; remaining?: number }> | null
}

/**
 * A GA4 report through the Data API's `properties.runReport`. More than one
 * date range adds GA4's own `dateRange` dimension, naming each row's range.
 */
export async function runGa4Report(accessToken: string, property_id: string, input: Ga4ReportInput): Promise<Ga4Report> {
  if (!/^\d+$/u.test(property_id)) throw new Error(`GA4 property id must be numeric: ${property_id}`)
  const dimensionFilter = buildGa4DimensionFilter(input.filters)
  const response = await fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${property_id}:runReport`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({
      dateRanges: input.dateRanges,
      dimensions: input.dimensions.map(name => ({ name })),
      metrics: input.metrics.map(name => ({ name })),
      ...(dimensionFilter ? { dimensionFilter } : {}),
      ...(input.orderBy ? { orderBys: [{ desc: input.orderBy.desc, ...(input.orderBy.kind === 'metric' ? { metric: { metricName: input.orderBy.field } } : { dimension: { dimensionName: input.orderBy.field } }) }] } : {}),
      limit: input.limit,
      offset: input.offset,
      returnPropertyQuota: true,
    }),
  })
  if (!response.ok) throw new Error(`Google Analytics report failed (${response.status}): ${(await response.text()).slice(0, 300)}`)
  const data = await response.json() as RawGa4ReportResponse
  if (!data.metadata?.timeZone || !data.metadata.currencyCode) throw new Error(`Google Analytics did not report property ${property_id}'s time zone and currency`)
  return {
    rows: parseGa4Rows(property_id, data),
    rowCount: data.rowCount ?? (data.rows?.length ?? 0),
    timeZone: data.metadata.timeZone,
    currencyCode: data.metadata.currencyCode,
    propertyQuota: data.propertyQuota ?? null,
  }
}

export interface Ga4RealtimeReportInput {
  dimensions: string[]
  metrics: string[]
  filters: Ga4Filter[]
  minuteRanges?: Array<{ startMinutesAgo?: number; endMinutesAgo?: number; name?: string }>
  limit: number
}

/** Reads live GA4 activity from the last 30 minutes via `properties.runRealtimeReport`. */
export async function runGa4RealtimeReport(accessToken: string, property_id: string, input: Ga4RealtimeReportInput) {
  if (!/^\d+$/u.test(property_id)) throw new Error(`GA4 property id must be numeric: ${property_id}`)
  const dimensionFilter = buildGa4DimensionFilter(input.filters)
  const response = await fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${property_id}:runRealtimeReport`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({
      dimensions: input.dimensions.map(name => ({ name })),
      metrics: input.metrics.map(name => ({ name })),
      ...(dimensionFilter ? { dimensionFilter } : {}),
      ...(input.minuteRanges?.length ? { minuteRanges: input.minuteRanges } : {}),
      limit: input.limit,
      returnPropertyQuota: true,
    }),
  })
  if (!response.ok) throw new Error(`Google Analytics realtime report failed (${response.status}): ${(await response.text()).slice(0, 300)}`)
  const data = await response.json() as RawGa4ReportResponse
  return {
    rows: parseGa4Rows(property_id, data),
    rowCount: data.rowCount ?? (data.rows?.length ?? 0),
    propertyQuota: data.propertyQuota ?? null,
  }
}

/** Reads the connected GA4 property's metadata, web data streams, key events and Google Ads links. */
export async function getGa4PropertyConfig(accessToken: string, property_id: string) {
  if (!/^\d+$/u.test(property_id)) throw new Error(`GA4 property id must be numeric: ${property_id}`)
  const base = `https://analyticsadmin.googleapis.com/v1beta/properties/${property_id}`
  const [property, streams, keyEvents, adsLinks] = await Promise.all([
    googleJson<{ displayName?: string; timeZone?: string; currencyCode?: string; industryCategory?: string }>(base, accessToken),
    googleJson<{ dataStreams?: Array<{ name?: string; displayName?: string; type?: string; webStreamData?: { measurementId?: string; defaultUri?: string } }> }>(`${base}/dataStreams?pageSize=200`, accessToken),
    googleJson<{ keyEvents?: Array<{ name?: string; eventName?: string; countingMethod?: string; defaultValue?: { numericValue?: number; currencyCode?: string }; createTime?: string }> }>(`${base}/keyEvents?pageSize=200`, accessToken),
    googleJson<{ googleAdsLinks?: Array<{ name?: string; customerId?: string; adsPersonalizationEnabled?: boolean; createTime?: string }> }>(`${base}/googleAdsLinks?pageSize=200`, accessToken),
  ])

  return {
    property: {
      property_id,
      display_name: property.displayName ?? null,
      time_zone: property.timeZone ?? null,
      currency_code: property.currencyCode ?? null,
      industry_category: property.industryCategory ?? null,
    },
    data_streams: (streams.dataStreams ?? []).map(stream => ({
      stream_id: stream.name?.split('/').pop() ?? null,
      display_name: stream.displayName ?? null,
      type: stream.type ?? null,
      measurement_id: stream.webStreamData?.measurementId ?? null,
      default_uri: stream.webStreamData?.defaultUri ?? null,
    })),
    key_events: (keyEvents.keyEvents ?? []).map(event => ({
      event_name: event.eventName ?? null,
      counting_method: event.countingMethod ?? null,
      default_value: event.defaultValue?.numericValue ?? null,
      default_currency: event.defaultValue?.currencyCode ?? null,
      create_time: event.createTime ?? null,
    })),
    google_ads_links: (adsLinks.googleAdsLinks ?? []).map(link => ({
      resource_name: link.name ?? null,
      customer_id: link.customerId ?? null,
      ads_personalization_enabled: link.adsPersonalizationEnabled ?? null,
      create_time: link.createTime ?? null,
    })),
  }
}
