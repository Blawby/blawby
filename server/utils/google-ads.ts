import { linkedAccountAccessToken, type CloudflareEnv } from './auth'
import { readIntegration, storeIntegration } from './organization-integrations'
import { publishManagedAdSpendWake, requireRecordedManagedSpend } from '~/server/domain/payments/ad-spend'
import { HTTPError } from 'nitro'
import { isValidTimezone } from '~/utils/timezone'
import { queryFirst } from '~/server/db'
import { GOOGLE_ADS_CONVERSIONS, type GoogleAdsConversion } from '~/utils/organization-conversion-events'

/**
 * Google Ads as a product of its own, over a Better Auth linked Google
 * account. This module owns the Google Ads customer chosen, and the
 * `account_id` it was chosen through; the account and its tokens are Better Auth's.
 */

export interface GoogleAdsCustomer {
  customerId: string
  formatted_customer_id: string
  /** Null when Google would not describe the account; `error` or `not_enabled` says why. */
  descriptiveName: string | null
  currencyCode?: string
  timeZone?: string
  is_manager?: boolean
  /** Google reports the account cancelled or not yet set up (`CUSTOMER_NOT_ENABLED`); it cannot be connected. */
  not_enabled?: true
  error?: string
}

/** Google's own reason for a failed request, from its structured error when it sent one. */
function googleAdsError(status: number, body: string): { code?: string; message: string; reason: string } {
  type Failure = { error?: { code?: number; status?: string; message?: string; details?: Array<{ errors?: Array<{ message?: string; errorCode?: Record<string, string>; location?: { fieldPathElements?: Array<{ fieldName: string; index?: number }> } }> }> } }
  const parsed = (() => { try { return JSON.parse(body) as Failure } catch { return null } })()
  if (!parsed) return { message: `${status}: ${body.slice(0, 200)}`, reason: body.slice(0, 500) }
  const details = (parsed.error?.details ?? []).flatMap(detail => detail.errors ?? [])
  const code = details[0]?.errorCode ? Object.values(details[0].errorCode)[0] : undefined
  const reason = details.map(detail => {
    const detailCode = Object.values(detail.errorCode ?? {})[0]
    const field = detail.location?.fieldPathElements?.map(element => element.index === undefined ? element.fieldName : `${element.fieldName}[${element.index}]`).join('.')
    return `${detailCode ? `${detailCode}: ` : ''}${detail.message ?? parsed.error?.message ?? body.slice(0, 200)}${field ? ` (${field})` : ''}`
  }).join('; ') || parsed.error?.message || body.slice(0, 500)
  return { code, message: code ? reason : `${status}: ${reason}`, reason }
}

/** Formats a 10-digit customer ID as XXX-XXX-XXXX */
export function formatGoogleAdsCustomerId(customerId: string): string {
  const digits = customerId.replace(/\D/g, '')
  if (digits.length === 10) {
    return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`
  }
  return customerId
}

/** The Google Ads accounts the connected Google account has access to. */
export async function listGoogleAdsAccounts(accessToken: string, developerToken?: string): Promise<GoogleAdsCustomer[]> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
  }
  if (developerToken) {
    headers['developer-token'] = developerToken
  }

  // 1. List accessible customers
  const listResponse = await fetch('https://googleads.googleapis.com/v25/customers:listAccessibleCustomers', {
    headers,
  })

  if (!listResponse.ok) {
    throw new Error(`${listResponse.status} ${listResponse.statusText}: ${(await listResponse.text()).slice(0, 300)}`)
  }

  const listData = (await listResponse.json()) as { resourceNames?: string[] }
  const resourceNames = listData.resourceNames ?? []
  if (resourceNames.length === 0) {
    return []
  }

  // 2. Each customer's own details. Google answers per account, and an account
  // it will not describe is listed with Google's reason, never with a made-up
  // name; a cancelled or never-enabled account is marked as such.
  const customers: GoogleAdsCustomer[] = []
  for (const resourceName of resourceNames) {
    const customerId = resourceName.replace(/^customers\//, '')
    const formatted_customer_id = formatGoogleAdsCustomerId(customerId)
    const searchResponse = await fetch(`https://googleads.googleapis.com/v25/customers/${customerId}/googleAds:search`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: 'SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone, customer.manager, customer.status FROM customer LIMIT 1',
      }),
    })
    if (!searchResponse.ok) {
      const failure = googleAdsError(searchResponse.status, await searchResponse.text())
      customers.push(failure.code === 'CUSTOMER_NOT_ENABLED'
        ? { customerId, formatted_customer_id, descriptiveName: null, not_enabled: true }
        : { customerId, formatted_customer_id, descriptiveName: null, error: failure.message })
      continue
    }
    const searchData = (await searchResponse.json()) as {
      results?: Array<{ customer?: { id?: string; descriptiveName?: string; currencyCode?: string; timeZone?: string; manager?: boolean } }>
    }
    const c = searchData.results?.[0]?.customer
    if (!c) throw new Error(`Google Ads returned no customer row for ${formatted_customer_id}`)
    customers.push({ customerId, formatted_customer_id, descriptiveName: c.descriptiveName ?? null, currencyCode: c.currencyCode, timeZone: c.timeZone, is_manager: c.manager ?? false })
  }

  return customers
}

/** Connects the Google Ads customer to the organization. */
export async function selectGoogleAdsCustomer(
  env: CloudflareEnv,
  organizationId: string,
  accountId: string,
  customerId: string,
  customerName: string,
  managedAds = false,
  expected?: { revision: string | null },
): Promise<string> {
  await requireRecordedManagedSpend(env.DB, env, organizationId)
  const current = await readIntegration(env.DB, organizationId, 'google_ads')
  if (expected && (current?.revision ?? null) !== expected.revision) {
    throw new HTTPError({ statusCode: 409, message: 'Google Ads changed. Reload the connection before saving.' })
  }
  if (current && !managedAds) throw new HTTPError({ statusCode: 409, message: 'Disconnect Google Ads before connecting again.' })
  // A manager account holds other accounts; it has no campaigns or results of its own.
  const { accessToken } = await linkedAccountAccessToken(env, accountId)
  const account = await getGoogleAdsCustomer(accessToken, env.GOOGLE_ADS_DEVELOPER_TOKEN, customerId)
  if (account.is_manager) {
    throw new HTTPError({ statusCode: 422, message: 'That is a Google Ads manager account. Choose one of the accounts it manages.' })
  }
  if (managedAds && account.currencyCode !== 'USD') throw new HTTPError({ statusCode: 422, message: 'Managed ads requires a Google Ads account billed in USD.' })
  // The account measures the site's conversions through actions Blawby keeps in it; Zaraz fires them.
  const site = await queryFirst<{ consultation: number }>(env.DB, 'SELECT consultation_settings_json IS NOT NULL AS consultation FROM organization WHERE id = ?', [organizationId])
  if (!site) throw new Error(`Organization ${organizationId} not found`)
  await createMissingGoogleAdsConversions(
    { accessToken, developerToken: env.GOOGLE_ADS_DEVELOPER_TOKEN, customerId },
    GOOGLE_ADS_CONVERSIONS.filter(conversion => conversion.sites === 'all' || (conversion.sites === 'consultation') === (site.consultation === 1)),
  )
  const revision = await storeIntegration(env.DB, organizationId, 'google_ads', {
    account_id: accountId,
    target_id: customerId,
    target_name: customerName,
  }, { revision: current?.revision ?? null })
  await (await import('~/server/utils/zaraz-analytics')).reconcileZarazAnalytics(env, env.DB)
  await publishManagedAdSpendWake(env, organizationId)
  return revision
}

const conversionNameList = GOOGLE_ADS_CONVERSIONS.map(conversion => `'${conversion.name}'`).join(', ')

/** Creates each of the given conversion actions the account does not already have, by name. */
async function createMissingGoogleAdsConversions(connection: GoogleAdsConnection, conversions: readonly GoogleAdsConversion[]) {
  const rows = await searchGoogleAdsRows<{ conversionAction?: { name?: string } }>(connection, `
    SELECT conversion_action.name FROM conversion_action
    WHERE conversion_action.name IN (${conversionNameList}) AND conversion_action.status != 'REMOVED'
  `, 'Google Ads conversion actions failed')
  const existing = new Set(rows.map(row => row.conversionAction?.name))
  const missing = conversions.filter(conversion => !existing.has(conversion.name))
  if (!missing.length) return
  await mutateGoogleAds(connection, missing.map(conversion => ({
    conversionActionOperation: {
      create: {
        name: conversion.name, type: 'WEBPAGE', category: conversion.category, status: 'ENABLED',
        primaryForGoal: conversion.primary, countingType: 'ONE_PER_CLICK',
      },
    },
  })), 'Google Ads conversion action creation failed', { sources: missing.map(conversion => conversion.name) })
}

export interface GoogleAdsConversionTag {
  name: GoogleAdsConversion['name']
  /** The account's conversion ID, the number in `AW-<id>`. */
  conversionId: string
  label: string
}

/** The conversion ID and event label of each enabled Blawby conversion action in the account, read from Google's own tag snippet. */
export async function readGoogleAdsConversionTags(connection: GoogleAdsConnection): Promise<GoogleAdsConversionTag[]> {
  const rows = await searchGoogleAdsRows<{ conversionAction?: { name?: string; tagSnippets?: Array<{ eventSnippet?: string }> } }>(connection, `
    SELECT conversion_action.name, conversion_action.tag_snippets FROM conversion_action
    WHERE conversion_action.name IN (${conversionNameList}) AND conversion_action.status = 'ENABLED' AND conversion_action.type = 'WEBPAGE'
  `, 'Google Ads conversion tags failed')
  return rows.map(({ conversionAction }) => {
    const name = GOOGLE_ADS_CONVERSIONS.find(conversion => conversion.name === conversionAction?.name)?.name
    if (!name) throw new Error('Google Ads returned a conversion action that was not asked for')
    const sendTo = (conversionAction?.tagSnippets ?? [])
      .map(snippet => snippet.eventSnippet?.match(/'send_to':\s*'AW-(\d+)\/([\w-]+)'/))
      .find(match => match)
    if (!sendTo) throw new Error(`Google Ads returned no event snippet for the conversion action "${name}"`)
    return { name, conversionId: sendTo[1]!, label: sendTo[2]! }
  })
}

function googleAdsHeaders(accessToken: string, developerToken?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  }
  if (developerToken) headers['developer-token'] = developerToken
  return headers
}

function cleanCustomerId(customerId: string): string {
  return customerId.replace(/\D/g, '')
}

export interface GoogleAdsCampaignSummary {
  id: string
  name: string
  status: string
  channelType: string
  budgetAmountMicros: number
  budgetId?: string
  clicks: number
  impressions: number
  costMicros: number
  conversions: number
}

/** List active/paused campaigns for a customer */
export async function listGoogleAdsCampaigns(
  accessToken: string,
  developerToken: string | undefined,
  customerId: string,
  statusFilter?: 'ENABLED' | 'PAUSED' | 'ALL',
  /** Metrics for these calendar days (YYYY-MM-DD, the account's time zone); all time when absent. */
  range?: { startDate: string; endDate: string },
): Promise<GoogleAdsCampaignSummary[]> {
  const cid = cleanCustomerId(customerId)
  for (const date of range ? [range.startDate, range.endDate] : []) {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(date)) throw new Error(`Google Ads date range must be calendar days: ${date}`)
  }
  // A range reports what spent in it, removed campaigns included; without one, the list is what still exists.
  const whereClause = [
    ...(statusFilter && statusFilter !== 'ALL' ? [`campaign.status = '${statusFilter}'`] : range ? [] : [`campaign.status != 'REMOVED'`]),
    ...(range ? [`segments.date BETWEEN '${range.startDate}' AND '${range.endDate}'`] : []),
  ].join(' AND ')

  const response = await fetch(`https://googleads.googleapis.com/v25/customers/${cid}/googleAds:search`, {
    method: 'POST',
    headers: googleAdsHeaders(accessToken, developerToken),
    body: JSON.stringify({
      query: `SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, campaign_budget.amount_micros, campaign_budget.id, metrics.clicks, metrics.impressions, metrics.cost_micros, metrics.conversions FROM campaign WHERE ${whereClause} ORDER BY metrics.cost_micros DESC LIMIT 100`,
    }),
  })

  if (!response.ok) {
    throw new Error(`Google Ads API error (${response.status}): ${(await response.text()).slice(0, 300)}`)
  }

  const data = (await response.json()) as {
    results?: Array<{
      campaign?: { id?: string; name?: string; status?: string; advertisingChannelType?: string }
      campaignBudget?: { id?: string; amountMicros?: string }
      metrics?: { clicks?: string; impressions?: string; costMicros?: string; conversions?: number }
    }>
  }

  return (data.results ?? []).map(row => ({
    id: row.campaign?.id ?? '',
    name: row.campaign?.name ?? '',
    status: row.campaign?.status ?? 'UNKNOWN',
    channelType: row.campaign?.advertisingChannelType ?? 'SEARCH',
    budgetAmountMicros: Number(row.campaignBudget?.amountMicros ?? 0),
    budgetId: row.campaignBudget?.id,
    clicks: Number(row.metrics?.clicks ?? 0),
    impressions: Number(row.metrics?.impressions ?? 0),
    costMicros: Number(row.metrics?.costMicros ?? 0),
    conversions: Number(row.metrics?.conversions ?? 0),
  }))
}

/** One row of a Google Ads `googleAds:search` response, as the fields the readers below use. */
interface GoogleAdsSearchRow {
  campaign?: { id?: string; name?: string; status?: string; advertisingChannelType?: string }
  campaignBudget?: { id?: string; amountMicros?: string | number }
  metrics?: { clicks?: string | number; impressions?: string | number; costMicros?: string | number; conversions?: string | number }
  adGroup?: { id?: string; name?: string; status?: string }
  adGroupCriterion?: { keyword?: { text?: string; matchType?: GoogleAdsKeyword['matchType'] }; status?: GoogleAdsKeyword['status']; negative?: boolean }
  adGroupAd?: { ad?: { responsiveSearchAd?: { headlines?: Array<{ text?: string }>; descriptions?: Array<{ text?: string }> }; finalUrls?: string[] } }
}

export interface GoogleAdsKeyword {
  text: string
  matchType: 'EXACT' | 'PHRASE' | 'BROAD'
  status?: 'ENABLED' | 'PAUSED'
  negative?: boolean
}

export interface GoogleAdsCampaignDetail extends GoogleAdsCampaignSummary {
  adGroups: Array<{
    id: string
    name: string
    status: string
  }>
  keywords: GoogleAdsKeyword[]
  headlines: string[]
  descriptions: string[]
  finalUrls: string[]
}

/** Get detailed campaign structure including keywords and ad copy */
export async function getGoogleAdsCampaignDetail(
  accessToken: string,
  developerToken: string | undefined,
  customerId: string,
  campaignId: string,
): Promise<GoogleAdsCampaignDetail> {
  if (!/^\d+$/u.test(campaignId)) throw new Error('campaignId must be a numeric Google Ads campaign ID')
  const cid = cleanCustomerId(customerId)
  const headers = googleAdsHeaders(accessToken, developerToken)

  // 1. Campaign & metrics
  const campResp = await fetch(`https://googleads.googleapis.com/v25/customers/${cid}/googleAds:search`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      query: `SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, campaign_budget.amount_micros, campaign_budget.id, metrics.clicks, metrics.impressions, metrics.cost_micros, metrics.conversions FROM campaign WHERE campaign.id = ${campaignId} LIMIT 1`,
    }),
  })
  if (!campResp.ok) throw new Error(`Google Ads query failed: ${(await campResp.text()).slice(0, 300)}`)
  const campData = await campResp.json() as { results?: GoogleAdsSearchRow[] }
  const cRow = campData.results?.[0]
  if (!cRow) throw new Error(`Campaign ${campaignId} not found`)
  if (!cRow.campaign?.id || !cRow.campaign.name || !cRow.campaign.status || !cRow.campaign.advertisingChannelType) {
    throw new Error(`Google Ads returned incomplete campaign details for ${campaignId}`)
  }

  // 2. Ad groups
  const adGroupResp = await fetch(`https://googleads.googleapis.com/v25/customers/${cid}/googleAds:search`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      query: `SELECT ad_group.id, ad_group.name, ad_group.status FROM ad_group WHERE ad_group.campaign = 'customers/${cid}/campaigns/${campaignId}' AND ad_group.status != 'REMOVED'`,
    }),
  })
  if (!adGroupResp.ok) throw await googleAdsFailure('Google Ads ad group query failed', adGroupResp)
  const adGroupsData = await adGroupResp.json() as { results?: GoogleAdsSearchRow[] }
  const adGroups = (adGroupsData.results ?? []).map(r => {
    if (!r.adGroup?.id || !r.adGroup.name || !r.adGroup.status) throw new Error(`Google Ads returned an incomplete ad group for campaign ${campaignId}`)
    return { id: r.adGroup.id, name: r.adGroup.name, status: r.adGroup.status }
  })

  // 3. Keywords
  const kwResp = await fetch(`https://googleads.googleapis.com/v25/customers/${cid}/googleAds:search`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      query: `SELECT ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, ad_group_criterion.status, ad_group_criterion.negative FROM ad_group_criterion WHERE ad_group.campaign = 'customers/${cid}/campaigns/${campaignId}' AND ad_group_criterion.type = 'KEYWORD' AND ad_group_criterion.status != 'REMOVED'`,
    }),
  })
  if (!kwResp.ok) throw await googleAdsFailure('Google Ads keyword query failed', kwResp)
  const kwData = await kwResp.json() as { results?: GoogleAdsSearchRow[] }
  const keywords: GoogleAdsKeyword[] = (kwData.results ?? []).map(r => {
    const keyword = r.adGroupCriterion?.keyword
    if (!keyword?.text || !keyword.matchType || !r.adGroupCriterion?.status) throw new Error(`Google Ads returned an incomplete keyword for campaign ${campaignId}`)
    return { text: keyword.text, matchType: keyword.matchType, status: r.adGroupCriterion.status, negative: r.adGroupCriterion.negative ?? false }
  })

  // 4. Responsive Search Ads
  const adResp = await fetch(`https://googleads.googleapis.com/v25/customers/${cid}/googleAds:search`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      query: `SELECT ad_group_ad.ad.responsive_search_ad.headlines, ad_group_ad.ad.responsive_search_ad.descriptions, ad_group_ad.ad.final_urls FROM ad_group_ad WHERE ad_group.campaign = 'customers/${cid}/campaigns/${campaignId}' AND ad_group_ad.status != 'REMOVED'`,
    }),
  })
  if (!adResp.ok) throw await googleAdsFailure('Google Ads responsive search ad query failed', adResp)
  const adData = await adResp.json() as { results?: GoogleAdsSearchRow[] }
  const headlines: string[] = []
  const descriptions: string[] = []
  const finalUrls: string[] = []

  for (const row of adData.results ?? []) {
    const rsa = row.adGroupAd?.ad?.responsiveSearchAd
    if (rsa?.headlines) {
      for (const h of rsa.headlines) {
        if (h.text && !headlines.includes(h.text)) headlines.push(h.text)
      }
    }
    if (rsa?.descriptions) {
      for (const d of rsa.descriptions) {
        if (d.text && !descriptions.includes(d.text)) descriptions.push(d.text)
      }
    }
    const urls = row.adGroupAd?.ad?.finalUrls ?? []
    for (const u of urls) {
      if (u && !finalUrls.includes(u)) finalUrls.push(u)
    }
  }

  return {
    id: cRow.campaign.id,
    name: cRow.campaign.name,
    status: cRow.campaign.status,
    channelType: cRow.campaign.advertisingChannelType,
    budgetAmountMicros: Number(cRow.campaignBudget?.amountMicros ?? 0),
    budgetId: cRow.campaignBudget?.id,
    clicks: Number(cRow.metrics?.clicks ?? 0),
    impressions: Number(cRow.metrics?.impressions ?? 0),
    costMicros: Number(cRow.metrics?.costMicros ?? 0),
    conversions: Number(cRow.metrics?.conversions ?? 0),
    adGroups,
    keywords,
    headlines,
    descriptions,
    finalUrls,
  }
}

export const GOOGLE_ADS_IMPRESSION_SHARE_LOCATIONS = ['ANYWHERE_ON_PAGE', 'TOP_OF_PAGE', 'ABSOLUTE_TOP_OF_PAGE'] as const

export type SearchCampaignBidding =
  | { type: 'MAXIMIZE_CLICKS' | 'MAXIMIZE_CONVERSIONS' }
  | {
      type: 'TARGET_IMPRESSION_SHARE'
      location: typeof GOOGLE_ADS_IMPRESSION_SHARE_LOCATIONS[number]
      location_fraction_micros: number
      cpc_bid_ceiling_micros: number
    }

export interface CreateSearchCampaignInput {
  bidding?: SearchCampaignBidding
  name: string
  dailyBudgetAmountMicros: number
  targetUrl: string
  keywords: Array<{ text: string; matchType?: 'EXACT' | 'PHRASE' | 'BROAD' }>
  headlines: string[]
  descriptions: string[]
  status?: 'ENABLED' | 'PAUSED'
  locationIds?: string[]
  containsEuPoliticalAdvertising?: boolean
}

export interface CreateCampaignResult {
  campaignId: string
  resourceName: string
  budgetResourceName: string
  adGroupResourceName: string
  adResourceName: string
  status: string
  requestId: string | null
}

export function requireNumericId(value: string, label: string): string {
  if (!/^\d+$/u.test(value)) throw new HTTPError({ statusCode: 400, message: `${label} must be a numeric Google Ads ID` })
  return value
}

function validateHttpUrl(value: string, label = 'targetUrl'): URL {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch (error) {
    throw new HTTPError({ statusCode: 400, message: `${label} must be a valid http or https URL`, cause: error })
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new HTTPError({ statusCode: 400, message: `${label} must be a valid http or https URL` })
  }
  return parsed
}

export interface KeywordSpec {
  text: string
  matchType?: 'EXACT' | 'PHRASE' | 'BROAD'
  negative?: boolean
  status?: 'ENABLED' | 'PAUSED'
}

function validateKeywordsInput(keywords: readonly KeywordSpec[]) {
  if (keywords.some(keyword => !keyword.text.trim()
    || (keyword.matchType !== undefined && !['EXACT', 'PHRASE', 'BROAD'].includes(keyword.matchType))
    || (keyword.status !== undefined && !['ENABLED', 'PAUSED'].includes(keyword.status)))) {
    throw new HTTPError({ statusCode: 400, message: 'Keywords require nonempty text, EXACT/PHRASE/BROAD matchType, and optional ENABLED/PAUSED status' })
  }
}

export function validateResponsiveSearchAdCopy(input: {
  finalUrl?: string
  headlines?: readonly string[]
  descriptions?: readonly string[]
  path1?: string
  path2?: string
}) {
  if (input.finalUrl !== undefined) validateHttpUrl(input.finalUrl, 'finalUrl')
  if (input.headlines !== undefined) {
    if (input.headlines.length < 3 || input.headlines.length > 15 || new Set(input.headlines).size !== input.headlines.length || input.headlines.some(text => !text.trim() || text.length > 30)) {
      throw new HTTPError({ statusCode: 400, message: 'Google Responsive Search Ads require 3 to 15 unique nonempty headlines of at most 30 characters each' })
    }
  }
  if (input.descriptions !== undefined) {
    if (input.descriptions.length < 2 || input.descriptions.length > 4 || new Set(input.descriptions).size !== input.descriptions.length || input.descriptions.some(text => !text.trim() || text.length > 90)) {
      throw new HTTPError({ statusCode: 400, message: 'Google Responsive Search Ads require 2 to 4 unique nonempty descriptions of at most 90 characters each' })
    }
  }
  for (const [label, path] of [['path1', input.path1], ['path2', input.path2]] as const) {
    if (path !== undefined && path.length > 15) {
      throw new HTTPError({ statusCode: 400, message: `${label} must be at most 15 characters` })
    }
  }
}

function validateSearchCampaignBidding(bidding: SearchCampaignBidding | undefined): void {
  if (bidding === undefined) return
  if (!bidding || typeof bidding !== 'object' || Array.isArray(bidding)) {
    throw new HTTPError({ statusCode: 400, message: 'bidding must be an object containing a supported strategy type' })
  }
  if (bidding.type === 'MAXIMIZE_CLICKS' || bidding.type === 'MAXIMIZE_CONVERSIONS') {
    if (Object.keys(bidding).length !== 1) throw new HTTPError({ statusCode: 400, message: `${bidding.type} only accepts type` })
    return
  }
  if (bidding.type !== 'TARGET_IMPRESSION_SHARE') throw new HTTPError({ statusCode: 400, message: 'Unsupported Search campaign bidding strategy' })
  if (Object.keys(bidding).some(key => !['type', 'location', 'location_fraction_micros', 'cpc_bid_ceiling_micros'].includes(key))) {
    throw new HTTPError({ statusCode: 400, message: 'Unexpected TARGET_IMPRESSION_SHARE bidding field' })
  }
  if (!GOOGLE_ADS_IMPRESSION_SHARE_LOCATIONS.includes(bidding.location)) throw new HTTPError({ statusCode: 400, message: 'Invalid target impression share location' })
  if (!Number.isSafeInteger(bidding.location_fraction_micros) || bidding.location_fraction_micros < 1 || bidding.location_fraction_micros > 1000000) {
    throw new HTTPError({ statusCode: 400, message: 'location_fraction_micros must be an integer from 1 to 1000000' })
  }
  if (!Number.isSafeInteger(bidding.cpc_bid_ceiling_micros) || bidding.cpc_bid_ceiling_micros < 1) {
    throw new HTTPError({ statusCode: 400, message: 'cpc_bid_ceiling_micros must be a positive safe integer in account currency micros' })
  }
}

function searchCampaignBiddingFields(bidding?: SearchCampaignBidding) {
  if (bidding?.type === 'MAXIMIZE_CONVERSIONS') return { maximizeConversions: {} }
  if (bidding?.type === 'TARGET_IMPRESSION_SHARE') {
    return { targetImpressionShare: {
      location: bidding.location,
      locationFractionMicros: String(bidding.location_fraction_micros),
      cpcBidCeilingMicros: String(bidding.cpc_bid_ceiling_micros),
    } }
  }
  return { targetSpend: {} }
}

export function validateGoogleAdsSearchCampaign(input: CreateSearchCampaignInput): void {
  validateSearchCampaignBidding(input.bidding)
  if (!input.name.trim()) throw new HTTPError({ statusCode: 400, message: 'Campaign name is required' })
  if (!Number.isSafeInteger(input.dailyBudgetAmountMicros) || input.dailyBudgetAmountMicros < 1000000) throw new HTTPError({ statusCode: 400, message: 'dailyBudgetAmountMicros must be an integer of at least 1000000' })
  if (input.containsEuPoliticalAdvertising !== undefined && typeof input.containsEuPoliticalAdvertising !== 'boolean') throw new HTTPError({ statusCode: 400, message: 'containsEuPoliticalAdvertising must be a boolean' })
  if (input.locationIds !== undefined && (!Array.isArray(input.locationIds) || input.locationIds.some(id => typeof id !== 'string' || !/^\d+$/u.test(id)))) throw new HTTPError({ statusCode: 400, message: 'locationIds must contain numeric Google geo target IDs' })
  if (input.status !== undefined && input.status !== 'ENABLED' && input.status !== 'PAUSED') throw new HTTPError({ statusCode: 400, message: 'Campaign status must be ENABLED or PAUSED' })
  validateResponsiveSearchAdCopy({ finalUrl: input.targetUrl, headlines: input.headlines, descriptions: input.descriptions })
  validateKeywordsInput(input.keywords)
}

/** Atomically creates a Search Campaign with Budget, Ad Group, Keywords, and RSA */
export async function createGoogleAdsSearchCampaign(
  accessToken: string,
  developerToken: string | undefined,
  customerId: string,
  input: CreateSearchCampaignInput,
): Promise<CreateCampaignResult> {
  validateGoogleAdsSearchCampaign(input)
  const cid = cleanCustomerId(customerId)
  const headers = googleAdsHeaders(accessToken, developerToken)

  const tempBudgetId = '-1'
  const tempCampaignId = '-2'
  const tempAdGroupId = '-3'

  const headlines = input.headlines.map(text => ({ text }))
  const descriptions = input.descriptions.map(text => ({ text }))

  const mutateOperations: Array<Record<string, unknown>> = [
    // 1. Budget
    {
      campaignBudgetOperation: {
        create: {
          resourceName: `customers/${cid}/campaignBudgets/${tempBudgetId}`,
          name: `Budget: ${input.name} (${Date.now()})`,
          amountMicros: String(input.dailyBudgetAmountMicros),
          deliveryMethod: 'STANDARD',
          explicitlyShared: false,
        },
      },
    },
    // 2. Campaign
    {
      campaignOperation: {
        create: {
          resourceName: `customers/${cid}/campaigns/${tempCampaignId}`,
          name: input.name,
          status: input.status ?? 'PAUSED',
          advertisingChannelType: 'SEARCH',
          campaignBudget: `customers/${cid}/campaignBudgets/${tempBudgetId}`,
          ...(input.containsEuPoliticalAdvertising === undefined ? {} : {
            containsEuPoliticalAdvertising: input.containsEuPoliticalAdvertising ? 'CONTAINS_EU_POLITICAL_ADVERTISING' : 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
          }),
          // Google Search only: Google refused Search Partners on create (CANNOT_TARGET_SEARCH_NETWORK).
          networkSettings: {
            targetGoogleSearch: true,
            targetSearchNetwork: false,
            targetContentNetwork: false,
            targetPartnerSearchNetwork: false,
          },
          ...searchCampaignBiddingFields(input.bidding),
        },
      },
    },
    // 3. Ad Group
    {
      adGroupOperation: {
        create: {
          resourceName: `customers/${cid}/adGroups/${tempAdGroupId}`,
          name: `${input.name} - Ad Group`,
          campaign: `customers/${cid}/campaigns/${tempCampaignId}`,
          status: 'ENABLED',
          type: 'SEARCH_STANDARD',
        },
      },
    },
  ]

  for (const id of new Set(input.locationIds)) {
    mutateOperations.push({
      campaignCriterionOperation: { create: {
        campaign: `customers/${cid}/campaigns/${tempCampaignId}`,
        location: { geoTargetConstant: `geoTargetConstants/${id}` },
      } },
    })
  }

  // 4. Keywords
  for (const kw of input.keywords) {
    mutateOperations.push({
      adGroupCriterionOperation: {
        create: {
          adGroup: `customers/${cid}/adGroups/${tempAdGroupId}`,
          status: 'ENABLED',
          keyword: {
            text: kw.text.trim(),
            matchType: kw.matchType ?? 'PHRASE',
          },
        },
      },
    })
  }

  // 5. Responsive Search Ad
  mutateOperations.push({
    adGroupAdOperation: {
      create: {
        adGroup: `customers/${cid}/adGroups/${tempAdGroupId}`,
        status: 'ENABLED',
        ad: {
          finalUrls: [input.targetUrl],
          responsiveSearchAd: {
            headlines,
            descriptions,
          },
        },
      },
    },
  })

  const response = await fetch(`https://googleads.googleapis.com/v26/customers/${cid}/googleAds:mutate`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ mutateOperations }),
  })

  if (!response.ok) {
    throw new Error(`Google Ads campaign creation failed: ${googleAdsError(response.status, await response.text()).message}`)
  }

  const result = await response.json() as {
    mutateOperationResponses?: Array<{
      campaignBudgetResult?: { resourceName: string }
      campaignResult?: { resourceName: string }
      adGroupResult?: { resourceName: string }
      adGroupAdResult?: { resourceName: string }
    }>
  }

  const responses = result.mutateOperationResponses ?? []
  const budgetRes = responses[0]?.campaignBudgetResult?.resourceName
  const campRes = responses[1]?.campaignResult?.resourceName
  const adGroupRes = responses[2]?.adGroupResult?.resourceName
  const adRes = responses[responses.length - 1]?.adGroupAdResult?.resourceName
  if (!budgetRes || !campRes || !adGroupRes || !adRes) throw new Error('Google Ads did not return a complete campaign creation receipt; inspect the account before retrying')
  const campaignId = campRes.split('/').pop()!

  return {
    campaignId,
    resourceName: campRes,
    budgetResourceName: budgetRes,
    adGroupResourceName: adGroupRes,
    adResourceName: adRes,
    status: input.status ?? 'PAUSED',
    requestId: response.headers.get('request-id'),
  }
}

export interface UpdateGoogleAdsCampaignInput { campaignId: string; status?: 'ENABLED' | 'PAUSED'; budgetId?: string; dailyBudgetAmountMicros?: number }

export function validateGoogleAdsCampaignUpdate(input: UpdateGoogleAdsCampaignInput): void {
  if (!/^\d+$/u.test(input.campaignId)) throw new HTTPError({ statusCode: 400, message: 'campaignId must be a numeric Google Ads campaign ID' })
  if (input.status !== undefined && input.status !== 'ENABLED' && input.status !== 'PAUSED') throw new HTTPError({ statusCode: 400, message: 'Campaign status must be ENABLED or PAUSED' })
  if ((input.budgetId !== undefined) !== (input.dailyBudgetAmountMicros !== undefined)) throw new HTTPError({ statusCode: 400, message: 'budget_id and daily_budget_micros must be supplied together' })
  if (input.status === undefined && input.dailyBudgetAmountMicros === undefined) throw new HTTPError({ statusCode: 400, message: 'Supply a status or daily budget to update' })
  if (input.dailyBudgetAmountMicros !== undefined && (!Number.isSafeInteger(input.dailyBudgetAmountMicros) || input.dailyBudgetAmountMicros < 1000000)) throw new HTTPError({ statusCode: 400, message: 'dailyBudgetAmountMicros must be an integer of at least 1000000' })
  if (input.budgetId !== undefined && !/^\d+$/u.test(input.budgetId)) throw new HTTPError({ statusCode: 400, message: 'budgetId must be a numeric Google Ads budget ID' })
}

/** Updates a campaign's requested status and budget in one Google Ads transaction. */
export async function updateGoogleAdsCampaign(
  accessToken: string,
  developerToken: string | undefined,
  customerId: string,
  input: UpdateGoogleAdsCampaignInput,
): Promise<{ resourceNames: string[]; requestId: string | null }> {
  validateGoogleAdsCampaignUpdate(input)

  const cid = cleanCustomerId(customerId)
  const headers = googleAdsHeaders(accessToken, developerToken)
  const mutateOperations: Array<Record<string, unknown>> = []

  if (input.budgetId !== undefined) {
    const response = await fetch(`https://googleads.googleapis.com/v25/customers/${cid}/googleAds:search`, {
      method: 'POST', headers,
      body: JSON.stringify({ query: `SELECT campaign_budget.id FROM campaign WHERE campaign.id = ${input.campaignId} LIMIT 1` }),
    })
    if (!response.ok) throw await googleAdsFailure('Google Ads campaign budget query failed', response)
    const data = await response.json() as { results?: GoogleAdsSearchRow[] }
    if (data.results?.[0]?.campaignBudget?.id !== input.budgetId) throw new Error(`Budget ${input.budgetId} does not belong to campaign ${input.campaignId}`)
    mutateOperations.push({ campaignBudgetOperation: {
      update: { resourceName: `customers/${cid}/campaignBudgets/${input.budgetId}`, amountMicros: String(input.dailyBudgetAmountMicros) },
      updateMask: 'amountMicros',
    } })
  }
  if (input.status !== undefined) {
    mutateOperations.push({ campaignOperation: {
      update: { resourceName: `customers/${cid}/campaigns/${input.campaignId}`, status: input.status },
      updateMask: 'status',
    } })
  }

  const response = await fetch(`https://googleads.googleapis.com/v25/customers/${cid}/googleAds:mutate`, {
    method: 'POST', headers, body: JSON.stringify({ mutateOperations }),
  })
  if (!response.ok) throw await googleAdsFailure('Google Ads campaign update failed', response)
  const result = await response.json() as { mutateOperationResponses?: Array<{ campaignBudgetResult?: { resourceName: string }; campaignResult?: { resourceName: string } }> }
  const receipts = result.mutateOperationResponses ?? []
  if (receipts.length !== mutateOperations.length || (input.budgetId !== undefined && !receipts.some(receipt => receipt.campaignBudgetResult?.resourceName === `customers/${cid}/campaignBudgets/${input.budgetId}`)) || (input.status !== undefined && !receipts.some(receipt => receipt.campaignResult?.resourceName === `customers/${cid}/campaigns/${input.campaignId}`))) {
    throw new Error('Google Ads did not return a complete campaign update receipt; inspect the account before retrying')
  }
  return {
    resourceNames: receipts.map(receipt => (receipt.campaignBudgetResult ?? receipt.campaignResult)!.resourceName),
    requestId: response.headers.get('request-id'),
  }
}

/** The account's currency, reporting timezone and name, independent of any reporting range. */
/**
 * Google's own reason for a refused request: each error's code and message from
 * the GoogleAdsFailure details, which a truncated body cuts off.
 */
async function googleAdsFailure(label: string, response: Response): Promise<Error> {
  return new Error(`${label} (${response.status}): ${googleAdsError(response.status, await response.text()).reason}`)
}

export type GoogleAdsConnection = {
  accessToken: string
  developerToken: string | undefined
  customerId: string
}

export async function searchGoogleAdsRows<T>(connection: GoogleAdsConnection, query: string, label: string): Promise<T[]> {
  const response = await fetch(`https://googleads.googleapis.com/v25/customers/${cleanCustomerId(connection.customerId)}/googleAds:search`, {
    method: 'POST',
    headers: googleAdsHeaders(connection.accessToken, connection.developerToken),
    body: JSON.stringify({ query }),
  })
  if (!response.ok) throw await googleAdsFailure(label, response)
  const data = await response.json() as { results?: T[] }
  return data.results ?? []
}

export async function getGoogleAdsCustomer(accessToken: string, developerToken: string | undefined, customerId: string): Promise<{ descriptiveName: string; currencyCode: string; timeZone: string; is_manager: boolean; containsEuPoliticalAdvertising?: string }> {
  const cid = cleanCustomerId(customerId)
  const [row] = await searchGoogleAdsRows<{
    customer?: { descriptiveName?: string; currencyCode?: string; timeZone?: string; manager?: boolean; containsEuPoliticalAdvertising?: string }
  }>({ accessToken, developerToken, customerId }, 'SELECT customer.descriptive_name, customer.currency_code, customer.time_zone, customer.manager, customer.contains_eu_political_advertising FROM customer LIMIT 1', 'Google Ads API error')
  const customer = row?.customer
  if (!customer?.currencyCode) throw new Error(`Google Ads did not describe customer ${cid}`)
  if (!isValidTimezone(customer.timeZone)) throw new Error(`Google Ads did not provide a valid reporting timezone for customer ${cid}`)
  return { descriptiveName: customer.descriptiveName ?? '', currencyCode: customer.currencyCode, timeZone: customer.timeZone, is_manager: customer.manager === true, containsEuPoliticalAdvertising: customer.containsEuPoliticalAdvertising }
}

/** Query aggregated Google Ads performance for date range */
export async function getGoogleAdsPerformanceSummary(
  accessToken: string,
  developerToken: string | undefined,
  customerId: string,
  startDate?: string,
  endDate?: string,
): Promise<{
  clicks: number
  impressions: number
  costMicros: number
  conversions: number
  averageCpcMicros: number
  /** The account's currency, which `costMicros` is in. */
  currencyCode: string
  /** The same numbers for each day with activity, in the account's time zone. */
  days: Array<{ date: string; clicks: number; impressions: number; costMicros: number; conversions: number }>
}> {
  const cid = cleanCustomerId(customerId)
  const headers = googleAdsHeaders(accessToken, developerToken)

  const start = startDate ?? new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10)
  const end = endDate ?? new Date().toISOString().slice(0, 10)

  const response = await fetch(`https://googleads.googleapis.com/v25/customers/${cid}/googleAds:search`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      query: `SELECT customer.currency_code, segments.date, metrics.clicks, metrics.impressions, metrics.cost_micros, metrics.conversions FROM customer WHERE segments.date BETWEEN '${start}' AND '${end}'`,
    }),
  })

  if (!response.ok) throw await googleAdsFailure('Google Ads search query failed', response)

  const data = await response.json() as {
    results?: Array<{
      customer?: { currencyCode?: string }
      /** Segmented by date, every row names its day. */
      segments: { date: string }
      metrics?: { clicks?: string; impressions?: string; costMicros?: string; conversions?: number }
    }>
  }

  const currencyCode = data.results?.[0]?.customer?.currencyCode
  if (data.results?.length && !currencyCode) throw new Error('Google Ads did not report the account currency')
  let clicks = 0
  let impressions = 0
  let costMicros = 0
  let conversions = 0

  const days: Array<{ date: string; clicks: number; impressions: number; costMicros: number; conversions: number }> = []
  for (const r of data.results ?? []) {
    const day = { date: r.segments.date, clicks: Number(r.metrics?.clicks ?? 0), impressions: Number(r.metrics?.impressions ?? 0), costMicros: Number(r.metrics?.costMicros ?? 0), conversions: Number(r.metrics?.conversions ?? 0) }
    days.push(day)
    clicks += day.clicks
    impressions += day.impressions
    costMicros += day.costMicros
    conversions += day.conversions
  }

  const averageCpcMicros = clicks > 0 ? Math.round(costMicros / clicks) : 0
  return { clicks, impressions, costMicros, conversions, averageCpcMicros, currencyCode: currencyCode ?? '', days }
}

export const GOOGLE_ADS_REPORTS = ['campaign_daily', 'search_terms', 'keywords', 'landing_pages', 'geography'] as const
export type GoogleAdsReport = typeof GOOGLE_ADS_REPORTS[number]

export interface GoogleAdsReportRow {
  /** campaign_daily: the campaign; search_terms: the searched words; keywords: the keyword; landing_pages: the final URL as written; geography: the country. */
  text: string
  /** keywords: EXACT, PHRASE or BROAD; search_terms: ADDED, EXCLUDED, NONE…; geography: LOCATION_OF_PRESENCE or AREA_OF_INTEREST. */
  detail: string | null
  /** campaign_daily: the day, in the account's time zone. */
  date: string | null
  campaignId: string | null
  campaignName: string | null
  adGroupId: string | null
  impressions: number
  clicks: number
  costMicros: number
  conversions: number
  conversionsValue: number
}

const REPORT_QUERIES: Record<GoogleAdsReport, { fields: string; from: string; order?: string }> = {
  campaign_daily: { from: 'campaign', fields: 'campaign.id, campaign.name, segments.date', order: 'segments.date, metrics.clicks DESC' },
  geography: { from: 'geographic_view', fields: 'geographic_view.country_criterion_id, geographic_view.location_type, campaign.id, campaign.name' },
  search_terms: { from: 'search_term_view', fields: 'search_term_view.search_term, search_term_view.status, campaign.id, campaign.name, ad_group.id' },
  keywords: { from: 'keyword_view', fields: 'ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, campaign.id, campaign.name, ad_group.id' },
  landing_pages: { from: 'landing_page_view', fields: 'landing_page_view.unexpanded_final_url' },
}

/**
 * One Google Ads report over calendar days in the account's time zone, through
 * GoogleAdsService.Search, most clicks first.
 */
export async function getGoogleAdsReport(
  accessToken: string,
  developerToken: string | undefined,
  customerId: string,
  input: { report: GoogleAdsReport; startDate: string; endDate: string; campaignId?: string | null; limit: number },
): Promise<GoogleAdsReportRow[]> {
  for (const date of [input.startDate, input.endDate]) {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(date)) throw new Error(`Google Ads date range must be calendar days: ${date}`)
  }
  if (input.campaignId && !/^\d+$/u.test(input.campaignId)) throw new Error('campaignId must be a numeric Google Ads campaign ID')
  if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 10000) throw new Error('limit must be 1 to 10000 rows')
  const query = REPORT_QUERIES[input.report]
  const where = [`segments.date BETWEEN '${input.startDate}' AND '${input.endDate}'`, ...(input.campaignId ? [`campaign.id = ${input.campaignId}`] : [])].join(' AND ')
  const response = await fetch(`https://googleads.googleapis.com/v25/customers/${cleanCustomerId(customerId)}/googleAds:search`, {
    method: 'POST',
    headers: googleAdsHeaders(accessToken, developerToken),
    body: JSON.stringify({
      query: `SELECT ${query.fields}, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, metrics.conversions_value FROM ${query.from} WHERE ${where} ORDER BY ${query.order ?? 'metrics.clicks DESC'} LIMIT ${input.limit}`,
    }),
  })
  if (!response.ok) throw await googleAdsFailure('Google Ads report failed', response)
  const data = await response.json() as {
    results?: Array<{
      searchTermView?: { searchTerm?: string; status?: string }
      adGroupCriterion?: { keyword?: { text?: string; matchType?: string } }
      landingPageView?: { unexpandedFinalUrl?: string }
      geographicView?: { countryCriterionId?: string | number; locationType?: string }
      segments?: { date?: string }
      campaign?: { id?: string; name?: string }
      adGroup?: { id?: string }
      metrics?: { impressions?: string | number; clicks?: string | number; costMicros?: string | number; conversions?: string | number; conversionsValue?: string | number }
    }>
  }
  // A country is a geo target constant; Google names it in a second read.
  const countries = input.report === 'geography'
    ? await geoTargetNames(accessToken, developerToken, customerId, [...new Set((data.results ?? []).map(row => String(row.geographicView?.countryCriterionId ?? '')).filter(Boolean))])
    : new Map<string, string>()
  return (data.results ?? []).map((row) => {
    const text = input.report === 'campaign_daily' ? row.campaign?.name
      : input.report === 'search_terms' ? row.searchTermView?.searchTerm
        : input.report === 'keywords' ? row.adGroupCriterion?.keyword?.text
          : input.report === 'landing_pages' ? row.landingPageView?.unexpandedFinalUrl
            : countries.get(String(row.geographicView?.countryCriterionId ?? ''))
    if (!text) throw new Error(`Google Ads returned a ${input.report} row without its name`)
    if (input.report === 'campaign_daily' && !row.segments?.date) throw new Error('Google Ads returned a campaign_daily row without its date')
    return {
      text,
      detail: (input.report === 'search_terms' ? row.searchTermView?.status
        : input.report === 'keywords' ? row.adGroupCriterion?.keyword?.matchType
          : input.report === 'geography' ? row.geographicView?.locationType : null) ?? null,
      date: row.segments?.date ?? null,
      campaignId: row.campaign?.id ?? null,
      campaignName: row.campaign?.name ?? null,
      adGroupId: row.adGroup?.id ?? null,
      impressions: Number(row.metrics?.impressions ?? 0),
      clicks: Number(row.metrics?.clicks ?? 0),
      costMicros: Number(row.metrics?.costMicros ?? 0),
      conversions: Number(row.metrics?.conversions ?? 0),
      conversionsValue: Number(row.metrics?.conversionsValue ?? 0),
    }
  })
}

/** Google's names for geo target constants, such as 2840 → United States. */
async function geoTargetNames(accessToken: string, developerToken: string | undefined, customerId: string, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map()
  if (!ids.every(id => /^\d+$/u.test(id))) throw new Error('Google Ads returned a country that is not a geo target constant')
  const response = await fetch(`https://googleads.googleapis.com/v25/customers/${cleanCustomerId(customerId)}/googleAds:search`, {
    method: 'POST',
    headers: googleAdsHeaders(accessToken, developerToken),
    body: JSON.stringify({ query: `SELECT geo_target_constant.id, geo_target_constant.name FROM geo_target_constant WHERE geo_target_constant.id IN (${ids.join(', ')})` }),
  })
  if (!response.ok) throw await googleAdsFailure('Google Ads country names failed', response)
  const data = await response.json() as { results?: Array<{ geoTargetConstant?: { id?: string | number; name?: string } }> }
  const names = new Map((data.results ?? []).flatMap(row => row.geoTargetConstant?.id !== undefined && row.geoTargetConstant.name ? [[String(row.geoTargetConstant.id), row.geoTargetConstant.name] as const] : []))
  const unnamed = ids.filter(id => !names.has(id))
  if (unnamed.length) throw new Error(`Google Ads did not name geo targets ${unnamed.join(', ')}`)
  return names
}

type MutateOperationResponse = {
  campaignBudgetResult?: { resourceName: string }
  campaignResult?: { resourceName: string }
  adGroupResult?: { resourceName: string }
  adGroupAdResult?: { resourceName: string }
  adResult?: { resourceName: string }
  adGroupCriterionResult?: { resourceName: string }
  campaignCriterionResult?: { resourceName: string }
  assetResult?: { resourceName: string }
  campaignAssetResult?: { resourceName: string }
  conversionActionResult?: { resourceName: string }
}

function receiptResourceName(response: MutateOperationResponse): string | undefined {
  return (
    response.adGroupResult?.resourceName
    ?? response.adGroupAdResult?.resourceName
    ?? response.adResult?.resourceName
    ?? response.adGroupCriterionResult?.resourceName
    ?? response.campaignCriterionResult?.resourceName
    ?? response.assetResult?.resourceName
    ?? response.campaignAssetResult?.resourceName
    ?? response.conversionActionResult?.resourceName
    ?? response.campaignBudgetResult?.resourceName
    ?? response.campaignResult?.resourceName
  )
}

/** Sends an atomic `googleAds:mutate` batch and verifies every operation produced a receipt. */
async function mutateGoogleAds(
  connection: GoogleAdsConnection,
  mutateOperations: Array<Record<string, unknown>>,
  label: string,
): Promise<{ resourceNames: string[]; responses: MutateOperationResponse[]; requestId: string | null }> {
  const cid = cleanCustomerId(connection.customerId)
  const response = await fetch(`https://googleads.googleapis.com/v25/customers/${cid}/googleAds:mutate`, {
    method: 'POST',
    headers: googleAdsHeaders(connection.accessToken, connection.developerToken),
    body: JSON.stringify({ mutateOperations }),
  })
  if (!response.ok) throw await googleAdsFailure(label, response)
  const result = await response.json() as { mutateOperationResponses?: MutateOperationResponse[] }
  const responses = result.mutateOperationResponses ?? []
  const resourceNames = responses.map(receiptResourceName).filter((name): name is string => Boolean(name))
  if (responses.length !== mutateOperations.length || resourceNames.length !== mutateOperations.length) {
    throw new Error(`${label} did not return a complete mutation receipt; inspect the account before retrying`)
  }
  return { resourceNames, responses, requestId: response.headers.get('request-id') }
}

export interface GoogleAdsAdItem {
  campaignId: string
  campaignName: string
  adGroupId: string
  adGroupName: string
  adId: string
  resourceName: string
  status: string
  adStrength: string | null
  approvalStatus: string | null
  reviewStatus: string | null
  policyTopics: string[]
  finalUrls: string[]
  path1: string | null
  path2: string | null
  headlines: string[]
  descriptions: string[]
  impressions: number
  clicks: number
  costMicros: number
  conversions: number
}

/** Lists individual Responsive Search Ads with per-ad strength, policy state, URLs and copy. */
export async function listGoogleAdsAds(
  connection: GoogleAdsConnection,
  input: { campaignId?: string; adGroupId?: string; status?: 'ENABLED' | 'PAUSED' | 'ALL' } = {},
): Promise<GoogleAdsAdItem[]> {
  const filters = ["ad_group_ad.status != 'REMOVED'", "ad_group.status != 'REMOVED'", "campaign.status != 'REMOVED'"]
  if (input.campaignId) filters.push(`campaign.id = ${requireNumericId(input.campaignId, 'campaign_id')}`)
  if (input.adGroupId) filters.push(`ad_group.id = ${requireNumericId(input.adGroupId, 'ad_group_id')}`)
  if (input.status && input.status !== 'ALL') filters.push(`ad_group_ad.status = '${input.status}'`)

  type Row = {
    campaign?: { id?: string; name?: string }
    adGroup?: { id?: string; name?: string }
    adGroupAd?: {
      resourceName?: string
      status?: string
      adStrength?: string
      policySummary?: { approvalStatus?: string; reviewStatus?: string; policyTopicEntries?: Array<{ topic?: string }> }
      ad?: {
        id?: string
        finalUrls?: string[]
        responsiveSearchAd?: {
          headlines?: Array<{ text?: string }>
          descriptions?: Array<{ text?: string }>
          path1?: string
          path2?: string
        }
      }
    }
    metrics?: { impressions?: string | number; clicks?: string | number; costMicros?: string | number; conversions?: string | number }
  }

  const rows = await searchGoogleAdsRows<Row>(connection, `
    SELECT campaign.id, campaign.name, ad_group.id, ad_group.name,
      ad_group_ad.resource_name, ad_group_ad.status, ad_group_ad.ad_strength,
      ad_group_ad.policy_summary.approval_status, ad_group_ad.policy_summary.review_status, ad_group_ad.policy_summary.policy_topic_entries,
      ad_group_ad.ad.id, ad_group_ad.ad.final_urls,
      ad_group_ad.ad.responsive_search_ad.headlines, ad_group_ad.ad.responsive_search_ad.descriptions,
      ad_group_ad.ad.responsive_search_ad.path1, ad_group_ad.ad.responsive_search_ad.path2,
      metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions
    FROM ad_group_ad
    WHERE ${filters.join(' AND ')}
    ORDER BY metrics.impressions DESC, ad_group_ad.ad.id DESC
    LIMIT 200
  `, 'Google Ads list ads failed')

  return rows.map((row) => {
    const ad = row.adGroupAd?.ad
    if (!row.campaign?.id || !row.adGroup?.id || !ad?.id || !row.adGroupAd?.status) {
      throw new Error('Google Ads returned an incomplete ad row')
    }
    return {
      campaignId: String(row.campaign.id),
      campaignName: row.campaign.name ?? '',
      adGroupId: String(row.adGroup.id),
      adGroupName: row.adGroup.name ?? '',
      adId: String(ad.id),
      resourceName: row.adGroupAd.resourceName ?? `customers/${cleanCustomerId(connection.customerId)}/adGroupAds/${row.adGroup.id}~${ad.id}`,
      status: row.adGroupAd.status,
      adStrength: row.adGroupAd.adStrength ?? null,
      approvalStatus: row.adGroupAd.policySummary?.approvalStatus ?? null,
      reviewStatus: row.adGroupAd.policySummary?.reviewStatus ?? null,
      policyTopics: (row.adGroupAd.policySummary?.policyTopicEntries ?? []).map(entry => entry.topic).filter((topic): topic is string => Boolean(topic)),
      finalUrls: ad.finalUrls ?? [],
      path1: ad.responsiveSearchAd?.path1 ?? null,
      path2: ad.responsiveSearchAd?.path2 ?? null,
      headlines: (ad.responsiveSearchAd?.headlines ?? []).map(item => item.text).filter((text): text is string => Boolean(text)),
      descriptions: (ad.responsiveSearchAd?.descriptions ?? []).map(item => item.text).filter((text): text is string => Boolean(text)),
      impressions: Number(row.metrics?.impressions ?? 0),
      clicks: Number(row.metrics?.clicks ?? 0),
      costMicros: Number(row.metrics?.costMicros ?? 0),
      conversions: Number(row.metrics?.conversions ?? 0),
    }
  })
}

export interface GoogleAdsKeywordItem {
  scope: 'ad_group' | 'campaign'
  criterionId: string
  resourceName: string
  campaignId: string
  campaignName: string
  adGroupId: string | null
  adGroupName: string | null
  text: string
  matchType: string
  status: string
  negative: boolean
  impressions: number
  clicks: number
  costMicros: number
  conversions: number
}

/** Lists positive and negative ad-group keywords and optional campaign-level negatives. */
export async function listGoogleAdsKeywords(
  connection: GoogleAdsConnection,
  input: { campaignId?: string; adGroupId?: string; status?: 'ENABLED' | 'PAUSED' | 'ALL'; includeNegatives?: boolean } = {},
): Promise<GoogleAdsKeywordItem[]> {
  const filters = ["ad_group_criterion.type = 'KEYWORD'", "ad_group_criterion.status != 'REMOVED'", "ad_group.status != 'REMOVED'", "campaign.status != 'REMOVED'"]
  if (input.campaignId) filters.push(`campaign.id = ${requireNumericId(input.campaignId, 'campaign_id')}`)
  if (input.adGroupId) filters.push(`ad_group.id = ${requireNumericId(input.adGroupId, 'ad_group_id')}`)
  if (input.status && input.status !== 'ALL') filters.push(`ad_group_criterion.status = '${input.status}'`)
  if (input.includeNegatives === false) filters.push('ad_group_criterion.negative = FALSE')

  type AdGroupKwRow = {
    campaign?: { id?: string; name?: string }
    adGroup?: { id?: string; name?: string }
    adGroupCriterion?: {
      criterionId?: string | number
      resourceName?: string
      status?: string
      negative?: boolean
      keyword?: { text?: string; matchType?: string }
    }
  }
  type KeywordMetricRow = {
    adGroupCriterion?: { criterionId?: string | number }
    metrics?: { impressions?: string | number; clicks?: string | number; costMicros?: string | number; conversions?: string | number }
  }

  // Google Ads v25 rejects metrics.* on FROM ad_group_criterion, so criteria metadata and
  // positive-keyword metrics from keyword_view are queried cleanly and joined by criterionId.
  const metricFilters = ["ad_group_criterion.type = 'KEYWORD'", "ad_group_criterion.status != 'REMOVED'", "ad_group.status != 'REMOVED'", "campaign.status != 'REMOVED'"]
  if (input.campaignId) metricFilters.push(`campaign.id = ${requireNumericId(input.campaignId, 'campaign_id')}`)
  if (input.adGroupId) metricFilters.push(`ad_group.id = ${requireNumericId(input.adGroupId, 'ad_group_id')}`)
  if (input.status && input.status !== 'ALL') metricFilters.push(`ad_group_criterion.status = '${input.status}'`)

  const [agRows, metricRows] = await Promise.all([
    searchGoogleAdsRows<AdGroupKwRow>(connection, `
      SELECT campaign.id, campaign.name, ad_group.id, ad_group.name,
        ad_group_criterion.criterion_id, ad_group_criterion.resource_name, ad_group_criterion.status, ad_group_criterion.negative,
        ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type
      FROM ad_group_criterion
      WHERE ${filters.join(' AND ')}
      ORDER BY ad_group_criterion.criterion_id DESC
      LIMIT 500
    `, 'Google Ads list keywords failed'),
    searchGoogleAdsRows<KeywordMetricRow>(connection, `
      SELECT ad_group_criterion.criterion_id,
        metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions
      FROM keyword_view
      WHERE ${metricFilters.join(' AND ')}
      ORDER BY metrics.impressions DESC
      LIMIT 500
    `, 'Google Ads list keyword metrics failed'),
  ])

  const metricsByCriterion = new Map<string, { impressions: number; clicks: number; costMicros: number; conversions: number }>()
  for (const row of metricRows) {
    const id = row.adGroupCriterion?.criterionId ? String(row.adGroupCriterion.criterionId) : null
    if (!id) continue
    metricsByCriterion.set(id, {
      impressions: Number(row.metrics?.impressions ?? 0),
      clicks: Number(row.metrics?.clicks ?? 0),
      costMicros: Number(row.metrics?.costMicros ?? 0),
      conversions: Number(row.metrics?.conversions ?? 0),
    })
  }

  const items: GoogleAdsKeywordItem[] = agRows.map((row) => {
    const criterion = row.adGroupCriterion
    if (!row.campaign?.id || !row.adGroup?.id || !criterion?.criterionId || !criterion.keyword?.text || !criterion.keyword.matchType || !criterion.status) {
      throw new Error('Google Ads returned an incomplete keyword row')
    }
    const criterionId = String(criterion.criterionId)
    const m = metricsByCriterion.get(criterionId)
    return {
      scope: 'ad_group',
      criterionId,
      resourceName: criterion.resourceName ?? `customers/${cleanCustomerId(connection.customerId)}/adGroupCriteria/${row.adGroup.id}~${criterion.criterionId}`,
      campaignId: String(row.campaign.id),
      campaignName: row.campaign.name ?? '',
      adGroupId: String(row.adGroup.id),
      adGroupName: row.adGroup.name ?? '',
      text: criterion.keyword.text,
      matchType: criterion.keyword.matchType,
      status: criterion.status,
      negative: criterion.negative ?? false,
      impressions: m?.impressions ?? 0,
      clicks: m?.clicks ?? 0,
      costMicros: m?.costMicros ?? 0,
      conversions: m?.conversions ?? 0,
    }
  })

  if (input.includeNegatives !== false && !input.adGroupId) {
    const campFilters = ["campaign_criterion.type = 'KEYWORD'", 'campaign_criterion.negative = TRUE', "campaign_criterion.status != 'REMOVED'", "campaign.status != 'REMOVED'"]
    if (input.campaignId) campFilters.push(`campaign.id = ${requireNumericId(input.campaignId, 'campaign_id')}`)
    type CampKwRow = {
      campaign?: { id?: string; name?: string }
      campaignCriterion?: { criterionId?: string | number; resourceName?: string; status?: string; negative?: boolean; keyword?: { text?: string; matchType?: string } }
    }
    const campRows = await searchGoogleAdsRows<CampKwRow>(connection, `
      SELECT campaign.id, campaign.name, campaign_criterion.criterion_id, campaign_criterion.resource_name,
        campaign_criterion.status, campaign_criterion.negative, campaign_criterion.keyword.text, campaign_criterion.keyword.match_type
      FROM campaign_criterion
      WHERE ${campFilters.join(' AND ')}
      LIMIT 500
    `, 'Google Ads list campaign negative keywords failed')
    for (const row of campRows) {
      const criterion = row.campaignCriterion
      if (!row.campaign?.id || !criterion?.criterionId || !criterion.keyword?.text || !criterion.keyword.matchType) continue
      items.push({
        scope: 'campaign',
        criterionId: String(criterion.criterionId),
        resourceName: criterion.resourceName ?? `customers/${cleanCustomerId(connection.customerId)}/campaignCriteria/${row.campaign.id}~${criterion.criterionId}`,
        campaignId: String(row.campaign.id),
        campaignName: row.campaign.name ?? '',
        adGroupId: null,
        adGroupName: null,
        text: criterion.keyword.text,
        matchType: criterion.keyword.matchType,
        status: criterion.status ?? 'ENABLED',
        negative: true,
        impressions: 0,
        clicks: 0,
        costMicros: 0,
        conversions: 0,
      })
    }
  }

  return items
}

/** Creates an ad group in an existing Search campaign with optional initial keywords. */
export async function createGoogleAdsAdGroup(
  connection: GoogleAdsConnection,
  input: { campaignId: string; name: string; status?: 'ENABLED' | 'PAUSED'; cpcBidMicros?: number; keywords?: KeywordSpec[] },
) {
  requireNumericId(input.campaignId, 'campaign_id')
  const name = input.name.trim()
  if (!name) throw new HTTPError({ statusCode: 400, message: 'Ad group name is required' })
  if (input.status !== undefined && input.status !== 'ENABLED' && input.status !== 'PAUSED') {
    throw new HTTPError({ statusCode: 400, message: 'Ad group status must be ENABLED or PAUSED' })
  }
  if (input.cpcBidMicros !== undefined && (!Number.isSafeInteger(input.cpcBidMicros) || input.cpcBidMicros < 10000)) {
    throw new HTTPError({ statusCode: 400, message: 'cpc_bid_micros must be an integer of at least 10000' })
  }
  const keywords = input.keywords ?? []
  validateKeywordsInput(keywords)

  const cid = cleanCustomerId(connection.customerId)
  const tempAdGroup = `customers/${cid}/adGroups/-1`
  const operations: Array<Record<string, unknown>> = [{
    adGroupOperation: {
      create: {
        resourceName: tempAdGroup,
        name,
        campaign: `customers/${cid}/campaigns/${input.campaignId}`,
        status: input.status ?? 'ENABLED',
        type: 'SEARCH_STANDARD',
        ...(input.cpcBidMicros !== undefined ? { cpcBidMicros: String(input.cpcBidMicros) } : {}),
      },
    },
  }]
  for (const kw of keywords) {
    operations.push({
      adGroupCriterionOperation: {
        create: {
          adGroup: tempAdGroup,
          status: kw.status ?? 'ENABLED',
          ...(kw.negative ? { negative: true } : {}),
          keyword: { text: kw.text.trim(), matchType: kw.matchType ?? 'PHRASE' },
        },
      },
    })
  }

  const { resourceNames, requestId } = await mutateGoogleAds(connection, operations, 'Google Ads ad group creation failed')
  const adGroupResourceName = resourceNames[0]!
  return {
    campaignId: input.campaignId,
    adGroupId: adGroupResourceName.split('/').pop()!,
    resourceName: adGroupResourceName,
    name,
    status: input.status ?? 'ENABLED',
    keywordResourceNames: resourceNames.slice(1),
    requestId,
  }
}

/** Updates an ad group's name, status or CPC bid. */
export async function updateGoogleAdsAdGroup(
  connection: GoogleAdsConnection,
  input: { adGroupId: string; name?: string; status?: 'ENABLED' | 'PAUSED'; cpcBidMicros?: number },
) {
  requireNumericId(input.adGroupId, 'ad_group_id')
  const update: Record<string, unknown> = { resourceName: `customers/${cleanCustomerId(connection.customerId)}/adGroups/${input.adGroupId}` }
  const mask: string[] = []
  if (input.name !== undefined) {
    const trimmed = input.name.trim()
    if (!trimmed) throw new HTTPError({ statusCode: 400, message: 'Ad group name cannot be empty' })
    update.name = trimmed
    mask.push('name')
  }
  if (input.status !== undefined) {
    if (input.status !== 'ENABLED' && input.status !== 'PAUSED') throw new HTTPError({ statusCode: 400, message: 'Ad group status must be ENABLED or PAUSED' })
    update.status = input.status
    mask.push('status')
  }
  if (input.cpcBidMicros !== undefined) {
    if (!Number.isSafeInteger(input.cpcBidMicros) || input.cpcBidMicros < 10000) throw new HTTPError({ statusCode: 400, message: 'cpc_bid_micros must be an integer of at least 10000' })
    update.cpcBidMicros = String(input.cpcBidMicros)
    mask.push('cpcBidMicros')
  }
  if (!mask.length) throw new HTTPError({ statusCode: 400, message: 'Supply name, status or cpc_bid_micros to update' })

  const { resourceNames, requestId } = await mutateGoogleAds(connection, [{ adGroupOperation: { update, updateMask: mask.join(',') } }], 'Google Ads ad group update failed')
  return { adGroupId: input.adGroupId, resourceNames, requestId }
}

/** Adds positive or negative keywords to an ad group, or negative keywords to a campaign. */
export async function addGoogleAdsKeywords(
  connection: GoogleAdsConnection,
  input: { adGroupId?: string; campaignId?: string; keywords: KeywordSpec[] },
) {
  if (Boolean(input.adGroupId) === Boolean(input.campaignId)) {
    throw new HTTPError({ statusCode: 400, message: 'Supply exactly one of ad_group_id or campaign_id' })
  }
  if (!input.keywords.length || input.keywords.length > 100) {
    throw new HTTPError({ statusCode: 400, message: 'Supply between 1 and 100 keywords' })
  }
  validateKeywordsInput(input.keywords)
  const cid = cleanCustomerId(connection.customerId)
  if (input.campaignId) {
    requireNumericId(input.campaignId, 'campaign_id')
    if (input.keywords.some(kw => !kw.negative)) {
      throw new HTTPError({ statusCode: 400, message: 'Campaign-level keywords must set negative: true' })
    }
    const operations = input.keywords.map(kw => ({
      campaignCriterionOperation: {
        create: {
          campaign: `customers/${cid}/campaigns/${input.campaignId}`,
          negative: true,
          keyword: { text: kw.text.trim(), matchType: kw.matchType ?? 'PHRASE' },
        },
      },
    }))
    const { resourceNames, requestId } = await mutateGoogleAds(connection, operations, 'Google Ads add campaign negative keywords failed')
    return { resourceNames, addedCount: resourceNames.length, requestId }
  }

  requireNumericId(input.adGroupId!, 'ad_group_id')
  const operations = input.keywords.map(kw => ({
    adGroupCriterionOperation: {
      create: {
        adGroup: `customers/${cid}/adGroups/${input.adGroupId}`,
        status: kw.status ?? 'ENABLED',
        ...(kw.negative ? { negative: true } : {}),
        keyword: { text: kw.text.trim(), matchType: kw.matchType ?? 'PHRASE' },
      },
    },
  }))
  const { resourceNames, requestId } = await mutateGoogleAds(connection, operations, 'Google Ads add keywords failed')
  return { resourceNames, addedCount: resourceNames.length, requestId }
}

/** Pauses, enables or removes existing ad-group or campaign-level keyword criteria. */
export async function updateGoogleAdsKeywords(
  connection: GoogleAdsConnection,
  input: { operations: Array<{ scope: 'ad_group' | 'campaign'; parentId: string; criterionId: string; action: 'update' | 'remove'; status?: 'ENABLED' | 'PAUSED' }> },
) {
  if (!input.operations.length || input.operations.length > 100) {
    throw new HTTPError({ statusCode: 400, message: 'Supply between 1 and 100 keyword operations' })
  }
  const cid = cleanCustomerId(connection.customerId)
  const mutateOperations = input.operations.map((op) => {
    const parentId = requireNumericId(op.parentId, op.scope === 'campaign' ? 'campaign_id' : 'ad_group_id')
    const criterionId = requireNumericId(op.criterionId, 'criterion_id')
    if (op.scope === 'campaign') {
      if (op.action !== 'remove') throw new HTTPError({ statusCode: 400, message: 'Campaign negative keywords only support action: remove' })
      return { campaignCriterionOperation: { remove: `customers/${cid}/campaignCriteria/${parentId}~${criterionId}` } }
    }
    const resourceName = `customers/${cid}/adGroupCriteria/${parentId}~${criterionId}`
    if (op.action === 'remove') return { adGroupCriterionOperation: { remove: resourceName } }
    if (op.status !== 'ENABLED' && op.status !== 'PAUSED') {
      throw new HTTPError({ statusCode: 400, message: 'Ad group keyword update requires status ENABLED or PAUSED' })
    }
    return { adGroupCriterionOperation: { update: { resourceName, status: op.status }, updateMask: 'status' } }
  })
  const { resourceNames, requestId } = await mutateGoogleAds(connection, mutateOperations, 'Google Ads keyword update failed')
  return { resourceNames, updatedCount: resourceNames.length, requestId }
}

/** Creates a Responsive Search Ad inside an existing ad group. */
export async function createGoogleAdsResponsiveSearchAd(
  connection: GoogleAdsConnection,
  input: { adGroupId: string; finalUrl: string; path1?: string; path2?: string; headlines: string[]; descriptions: string[]; status?: 'ENABLED' | 'PAUSED' },
) {
  requireNumericId(input.adGroupId, 'ad_group_id')
  if (input.status !== undefined && input.status !== 'ENABLED' && input.status !== 'PAUSED') {
    throw new HTTPError({ statusCode: 400, message: 'Ad status must be ENABLED or PAUSED' })
  }
  validateResponsiveSearchAdCopy({
    finalUrl: input.finalUrl, headlines: input.headlines, descriptions: input.descriptions, path1: input.path1, path2: input.path2,
  })
  const cid = cleanCustomerId(connection.customerId)
  const rsa: Record<string, unknown> = {
    headlines: input.headlines.map(text => ({ text })),
    descriptions: input.descriptions.map(text => ({ text })),
  }
  if (input.path1 !== undefined) rsa.path1 = input.path1
  if (input.path2 !== undefined) rsa.path2 = input.path2
  const { resourceNames, requestId } = await mutateGoogleAds(connection, [{
    adGroupAdOperation: {
      create: {
        adGroup: `customers/${cid}/adGroups/${input.adGroupId}`,
        status: input.status ?? 'ENABLED',
        ad: { finalUrls: [input.finalUrl], responsiveSearchAd: rsa },
      },
    },
  }], 'Google Ads create RSA failed')
  const resourceName = resourceNames[0]!
  return {
    adGroupId: input.adGroupId,
    adId: resourceName.split('~').pop()!,
    resourceName,
    status: input.status ?? 'ENABLED',
    requestId,
  }
}

/** Updates an existing Responsive Search Ad's copy, paths, final URL or status. */
export async function updateGoogleAdsResponsiveSearchAd(
  connection: GoogleAdsConnection,
  input: { adGroupId: string; adId: string; status?: 'ENABLED' | 'PAUSED' | 'REMOVED'; finalUrl?: string; path1?: string; path2?: string; headlines?: string[]; descriptions?: string[] },
) {
  requireNumericId(input.adGroupId, 'ad_group_id')
  requireNumericId(input.adId, 'ad_id')
  if (input.status !== undefined && input.status !== 'ENABLED' && input.status !== 'PAUSED' && input.status !== 'REMOVED') {
    throw new HTTPError({ statusCode: 400, message: 'Ad status must be ENABLED, PAUSED or REMOVED' })
  }
  validateResponsiveSearchAdCopy({
    finalUrl: input.finalUrl, headlines: input.headlines, descriptions: input.descriptions, path1: input.path1, path2: input.path2,
  })

  const cid = cleanCustomerId(connection.customerId)
  const mutateOperations: Array<Record<string, unknown>> = []
  const adUpdate: Record<string, unknown> = { resourceName: `customers/${cid}/ads/${input.adId}` }
  const adMask: string[] = []
  const rsaUpdate: Record<string, unknown> = {}
  if (input.finalUrl !== undefined) {
    adUpdate.finalUrls = [input.finalUrl]
    adMask.push('finalUrls')
  }
  if (input.headlines !== undefined) {
    rsaUpdate.headlines = input.headlines.map(text => ({ text }))
    adMask.push('responsiveSearchAd.headlines')
  }
  if (input.descriptions !== undefined) {
    rsaUpdate.descriptions = input.descriptions.map(text => ({ text }))
    adMask.push('responsiveSearchAd.descriptions')
  }
  if (input.path1 !== undefined) {
    rsaUpdate.path1 = input.path1
    adMask.push('responsiveSearchAd.path1')
  }
  if (input.path2 !== undefined) {
    rsaUpdate.path2 = input.path2
    adMask.push('responsiveSearchAd.path2')
  }
  if (adMask.length) {
    if (Object.keys(rsaUpdate).length) adUpdate.responsiveSearchAd = rsaUpdate
    mutateOperations.push({ adOperation: { update: adUpdate, updateMask: adMask.join(',') } })
  }
  const adGroupAdResource = `customers/${cid}/adGroupAds/${input.adGroupId}~${input.adId}`
  if (input.status === 'REMOVED') {
    mutateOperations.push({ adGroupAdOperation: { remove: adGroupAdResource } })
  } else if (input.status !== undefined) {
    mutateOperations.push({ adGroupAdOperation: { update: { resourceName: adGroupAdResource, status: input.status }, updateMask: 'status' } })
  }
  if (!mutateOperations.length) {
    throw new HTTPError({ statusCode: 400, message: 'Supply at least one ad field (status, final_url, path1, path2, headlines or descriptions) to update' })
  }
  const { resourceNames, requestId } = await mutateGoogleAds(connection, mutateOperations, 'Google Ads update RSA failed')
  return { adGroupId: input.adGroupId, adId: input.adId, resourceNames, requestId }
}

export interface GoogleAdsSitelinkAsset {
  assetId: string
  resourceName: string
  linkText: string
  description1: string | null
  description2: string | null
  finalUrls: string[]
  campaignLinks: Array<{ campaignId: string; campaignName: string; campaignAssetResourceName: string; status: string }>
}

/** Lists sitelink assets in the account and which campaigns each sitelink is attached to. */
export async function listGoogleAdsSitelinks(
  connection: GoogleAdsConnection,
  input: { campaignId?: string } = {},
): Promise<GoogleAdsSitelinkAsset[]> {
  if (input.campaignId) requireNumericId(input.campaignId, 'campaign_id')
  type AssetRow = {
    asset?: { id?: string | number; resourceName?: string; finalUrls?: string[]; sitelinkAsset?: { linkText?: string; description1?: string; description2?: string } }
  }
  type CampaignAssetRow = {
    campaign?: { id?: string; name?: string }
    asset?: { id?: string | number }
    campaignAsset?: { resourceName?: string; status?: string }
  }
  const [assetRows, linkRows] = await Promise.all([
    searchGoogleAdsRows<AssetRow>(connection, `
      SELECT asset.id, asset.resource_name, asset.final_urls,
        asset.sitelink_asset.link_text, asset.sitelink_asset.description1, asset.sitelink_asset.description2
      FROM asset WHERE asset.type = 'SITELINK' LIMIT 200
    `, 'Google Ads list sitelink assets failed'),
    searchGoogleAdsRows<CampaignAssetRow>(connection, `
      SELECT campaign.id, campaign.name, asset.id, campaign_asset.resource_name, campaign_asset.status
      FROM campaign_asset
      WHERE campaign_asset.field_type = 'SITELINK' AND campaign_asset.status != 'REMOVED'
        ${input.campaignId ? `AND campaign.id = ${input.campaignId}` : ''}
      LIMIT 500
    `, 'Google Ads list campaign sitelinks failed'),
  ])

  const linksByAsset = new Map<string, GoogleAdsSitelinkAsset['campaignLinks']>()
  for (const row of linkRows) {
    const assetId = row.asset?.id ? String(row.asset.id) : null
    if (!assetId || !row.campaign?.id || !row.campaignAsset?.resourceName) continue
    const list = linksByAsset.get(assetId) ?? []
    list.push({
      campaignId: String(row.campaign.id),
      campaignName: row.campaign.name ?? '',
      campaignAssetResourceName: row.campaignAsset.resourceName,
      status: row.campaignAsset.status ?? 'ENABLED',
    })
    linksByAsset.set(assetId, list)
  }

  return assetRows.flatMap((row) => {
    const id = row.asset?.id ? String(row.asset.id) : null
    const sl = row.asset?.sitelinkAsset
    if (!id || !sl?.linkText) return []
    const campaignLinks = linksByAsset.get(id) ?? []
    if (input.campaignId && !campaignLinks.length) return []
    return [{
      assetId: id,
      resourceName: row.asset?.resourceName ?? `customers/${cleanCustomerId(connection.customerId)}/assets/${id}`,
      linkText: sl.linkText,
      description1: sl.description1 ?? null,
      description2: sl.description2 ?? null,
      finalUrls: row.asset?.finalUrls ?? [],
      campaignLinks,
    }]
  })
}

/** Creates new sitelink assets, attaches existing sitelink assets, or detaches sitelinks from a campaign. */
export async function upsertGoogleAdsCampaignSitelinks(
  connection: GoogleAdsConnection,
  input: {
    campaignId: string
    createAndAttach?: Array<{ linkText: string; description1?: string; description2?: string; finalUrl: string }>
    attachAssetIds?: string[]
    detachResourceNames?: string[]
  },
) {
  requireNumericId(input.campaignId, 'campaign_id')
  const createList = input.createAndAttach ?? []
  const attachList = input.attachAssetIds ?? []
  const detachList = input.detachResourceNames ?? []
  if (!createList.length && !attachList.length && !detachList.length) {
    throw new HTTPError({ statusCode: 400, message: 'Supply create_and_attach, attach_asset_ids or detach_resource_names' })
  }
  const cid = cleanCustomerId(connection.customerId)
  const campaignResource = `customers/${cid}/campaigns/${input.campaignId}`
  const operations: Array<Record<string, unknown>> = []

  for (let i = 0; i < createList.length; i += 1) {
    const sl = createList[i]!
    const linkText = sl.linkText.trim()
    if (!linkText || linkText.length > 25) throw new HTTPError({ statusCode: 400, message: 'Sitelink link_text must be 1 to 25 characters' })
    for (const [label, desc] of [['description1', sl.description1], ['description2', sl.description2]] as const) {
      if (desc !== undefined && desc.length > 35) throw new HTTPError({ statusCode: 400, message: `Sitelink ${label} must be at most 35 characters` })
    }
    validateHttpUrl(sl.finalUrl, 'finalUrl')
    const tempAsset = `customers/${cid}/assets/-${i + 1}`
    operations.push({
      assetOperation: {
        create: {
          resourceName: tempAsset,
          finalUrls: [sl.finalUrl],
          sitelinkAsset: {
            linkText,
            ...(sl.description1 !== undefined ? { description1: sl.description1 } : {}),
            ...(sl.description2 !== undefined ? { description2: sl.description2 } : {}),
          },
        },
      },
    })
    operations.push({
      campaignAssetOperation: {
        create: { asset: tempAsset, campaign: campaignResource, fieldType: 'SITELINK' },
      },
    })
  }

  for (const assetId of attachList) {
    requireNumericId(assetId, 'asset_id')
    operations.push({
      campaignAssetOperation: {
        create: { asset: `customers/${cid}/assets/${assetId}`, campaign: campaignResource, fieldType: 'SITELINK' },
      },
    })
  }

  const expectedPrefix = `customers/${cid}/campaignAssets/${input.campaignId}~`
  for (const resourceName of detachList) {
    if (!resourceName.startsWith(expectedPrefix)) {
      throw new HTTPError({ statusCode: 400, message: `detach_resource_names entries must belong to campaign ${input.campaignId}` })
    }
    operations.push({ campaignAssetOperation: { remove: resourceName } })
  }

  const { resourceNames, requestId } = await mutateGoogleAds(connection, operations, 'Google Ads campaign sitelinks update failed')
  return { campaignId: input.campaignId, resourceNames, requestId }
}

/** Updates a Google Ads conversion action's goal priority (`primaryForGoal`) or name. */
export async function updateGoogleAdsConversionAction(
  connection: GoogleAdsConnection,
  input: { conversionActionId: string; primaryForGoal?: boolean; name?: string },
) {
  requireNumericId(input.conversionActionId, 'conversion_action_id')
  const cid = cleanCustomerId(connection.customerId)
  const update: Record<string, unknown> = { resourceName: `customers/${cid}/conversionActions/${input.conversionActionId}` }
  const mask: string[] = []
  if (input.primaryForGoal !== undefined) {
    update.primaryForGoal = input.primaryForGoal
    mask.push('primaryForGoal')
  }
  if (input.name !== undefined) {
    const trimmed = input.name.trim()
    if (!trimmed) throw new HTTPError({ statusCode: 400, message: 'Conversion action name cannot be empty' })
    update.name = trimmed
    mask.push('name')
  }
  if (!mask.length) throw new HTTPError({ statusCode: 400, message: 'Supply primary_for_goal or name to update' })
  const { resourceNames, requestId } = await mutateGoogleAds(connection, [{ conversionActionOperation: { update, updateMask: mask.join(',') } }], 'Google Ads update conversion action failed')
  return { conversionActionId: input.conversionActionId, resourceNames, requestId }
}
