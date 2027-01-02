import { HTTPError } from 'nitro'
import { linkedAccountAccessToken, readLinkedAccount, type CloudflareEnv } from './auth'
import { platformText } from '~/shared/platform-locales'
import { readIntegration, storeIntegration } from './organization-integrations'
import { publishManagedAdSpendWake, requireRecordedManagedSpend } from '~/server/domain/payments/ad-spend'
import { formBody, metaGraphRequest } from './meta-graph'

export const META_ADS_GRAPH_VERSION = 'v25.0'
const GRAPH_BASE = `https://graph.facebook.com/${META_ADS_GRAPH_VERSION}`

export interface MetaAdAccount {
  id: string
  account_id: string
  name: string
  currency: string
  timezone_name: string
  account_status: number
  amount_spent?: string
  is_manager?: boolean
  not_enabled?: boolean
  error?: string
}

export interface MetaAdsCampaign {
  id: string
  name: string
  status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED' | string
  objective?: string
  dailyBudget?: string
  lifetimeBudget?: string
  createdTime: string
}

export interface MetaAdsPerformanceSummary {
  costCents: number
  impressions: number
  clicks: number
  reach: number
  conversions: number
  currency: string
}

type MetaActions = Array<{ action_type: string; value: string }> | undefined

/** Purchases, schedules, registrations and leads, counting Meta's omni_ total in place of its per-surface part. */
function metaConversions(actions: MetaActions): number {
  if (!Array.isArray(actions)) return 0
  const actionTypes = new Set(actions.map(a => a.action_type))
  let conversions = 0
  for (const action of actions) {
    const type = action.action_type
    const isPurchase = type === 'omni_purchase' || (type === 'purchase' && !actionTypes.has('omni_purchase'))
    const isSchedule = type === 'omni_schedule' || (type === 'schedule' && !actionTypes.has('omni_schedule'))
    const isReg = type === 'omni_complete_registration' || (type === 'complete_registration' && !actionTypes.has('omni_complete_registration'))
    const isLead = type === 'lead' || type === 'contact'
    if (isPurchase || isSchedule || isReg || isLead) conversions += parseInt(action.value || '0', 10)
  }
  return conversions
}

/** Every row of a Graph edge, following `paging.next` (https://developers.facebook.com/docs/graph-api/results). */
async function graphPages<T>(url: string, accessToken: string): Promise<T[]> {
  const rows: T[] = []
  for (let next: string | undefined = url; next;) {
    const page: { data?: T[]; paging?: { next?: string } } = await metaGraphRequest(next, { headers: { authorization: `Bearer ${accessToken}` } })
    if (!Array.isArray(page.data)) throw new Error(`Meta answered ${url.split('?')[0]} without a data list`)
    rows.push(...page.data)
    next = page.paging?.next
  }
  return rows
}

/** Formats an ad account ID ensuring the 'act_' prefix Meta requires for ad accounts. */
export function formatMetaAdAccountId(rawId: string): string {
  const trimmed = rawId.trim()
  return trimmed.startsWith('act_') ? trimmed : `act_${trimmed}`
}

/** Strips the 'act_' prefix for clean account ID display. */
export function rawMetaAdAccountId(rawId: string): string {
  return rawId.trim().replace(/^act_/, '')
}

const AD_ACCOUNT_FIELDS = 'id,name,account_id,currency,timezone_name,account_status,amount_spent'

/** The ad accounts a granted business owns or manages for a client. */
async function businessAdAccounts(businesses: Array<string | number>, init: RequestInit): Promise<Array<Record<string, unknown>>> {
  const pages = await Promise.all(businesses.flatMap(business => ['owned_ad_accounts', 'client_ad_accounts'].map(edge =>
    metaGraphRequest<{ data?: Array<Record<string, unknown>> }>(`${GRAPH_BASE}/${String(business)}/${edge}?fields=${AD_ACCOUNT_FIELDS}&limit=100`, init))))
  const accounts = pages.flatMap(page => page.data ?? []).filter((item, index, all) => all.findIndex(other => other.id === item.id) === index)
  if (!accounts.length) throw new HTTPError({ statusCode: 409, message: 'Facebook shows no ad accounts in the business you chose. Add an ad account to it in Meta Business Suite, or use another account.', data: { code: 'META_ADS_NONE_IN_BUSINESS' } })
  return accounts
}

/** Graph reads at most 50 ids in one request (https://developers.facebook.com/docs/graph-api/batch-requests/). */
async function adAccountsById(ids: string[], init: RequestInit): Promise<Array<Record<string, unknown>>> {
  const pages = await Promise.all(Array.from({ length: Math.ceil(ids.length / 50) }, (_, page) =>
    metaGraphRequest<Record<string, Record<string, unknown>>>(`${GRAPH_BASE}/?ids=${ids.slice(page * 50, page * 50 + 50).join(',')}&fields=${AD_ACCOUNT_FIELDS}`, init)))
  return pages.flatMap(page => Object.values(page))
}

/**
 * The ad accounts the person granted Blawby. debug_token's scopes hold every
 * permission; granular_scopes names the assets of a permission granted for
 * chosen ones. An ads permission granted for every ad account covers the ad
 * accounts of the granted businesses
 * (https://developers.facebook.com/docs/graph-api/reference/debug_token/).
 */
export async function listMetaAdAccounts(env: CloudflareEnv, accessToken: string): Promise<MetaAdAccount[]> {
  if (!env.FACEBOOK_APP_ID || !env.FACEBOOK_APP_SECRET) throw new Error('Missing FACEBOOK_APP_ID or FACEBOOK_APP_SECRET configuration')
  const { data: token } = await metaGraphRequest<{ data?: { is_valid?: boolean; error?: { message?: string }; scopes?: string[]; granular_scopes?: Array<{ scope?: string; target_ids?: Array<string | number> }> } }>(
    `${GRAPH_BASE}/debug_token?input_token=${encodeURIComponent(accessToken)}`, { headers: { authorization: `Bearer ${env.FACEBOOK_APP_ID}|${env.FACEBOOK_APP_SECRET}` } })
  if (!token?.is_valid || !Array.isArray(token.granular_scopes)) throw new HTTPError({ statusCode: 502, message: `Facebook did not accept this Meta Ads sign-in: ${token?.error?.message ?? 'it returned no permissions'}`, data: { code: 'META_ADS_SIGN_IN_INVALID' } })
  // scopes lists every permission the sign-in holds; granular_scopes names the assets of those granted for chosen assets only.
  const ads = ['ads_read', 'ads_management'].filter(scope => token.scopes?.includes(scope))
  if (!ads.length) throw new HTTPError({ statusCode: 409, message: 'Facebook did not give Blawby your ad accounts. Use another account and choose an ad account.', data: { code: 'META_ADS_NOT_GRANTED', granted: token.scopes ?? [] } })
  const named = token.granular_scopes.filter(grant => ads.includes(grant.scope ?? '') && grant.target_ids?.length)
  const authorized = { headers: { authorization: `Bearer ${accessToken}` } }
  // A permission granted for every ad account covers the ad accounts of the businesses the person granted.
  const businesses = token.granular_scopes.find(grant => grant.scope === 'business_management')?.target_ids ?? []
  if (!named.length && !businesses.length) throw new HTTPError({ statusCode: 502, message: 'Facebook granted Blawby ad accounts without a business to read them from. Sign in again and choose your business.', data: { code: 'META_ADS_SIGN_IN_INVALID' } })
  const items = named.length
    ? await adAccountsById([...new Set(named.flatMap(grant => grant.target_ids!.map(id => formatMetaAdAccountId(String(id)))))], authorized)
    : await businessAdAccounts(businesses, authorized)
  return items.map((item) => {
    const id = String(item.id ?? '')
    const account_id = String(item.account_id ?? rawMetaAdAccountId(id))
    const name = String(item.name ?? account_id)
    if (typeof item.currency !== 'string' || !item.currency) {
      throw new Error(`Meta Ad Account ${id} is missing required currency`)
    }
    const currency = item.currency
    if (typeof item.timezone_name !== 'string' || !item.timezone_name) {
      throw new Error(`Meta Ad Account ${id} is missing required timezone_name`)
    }
    const timezone_name = item.timezone_name
    if (typeof item.account_status !== 'number') {
      throw new Error(`Meta Ad Account ${id} is missing required account_status`)
    }
    const account_status = item.account_status
    // Meta account_status 1 = ACTIVE; 2 = DISABLED, 3 = UNSETTLED, 100 = PENDING_CLOSURE, 101 = CLOSED
    const not_enabled = account_status !== 1

    return {
      id,
      account_id,
      name,
      currency,
      timezone_name,
      account_status,
      amount_spent: typeof item.amount_spent === 'string' ? item.amount_spent : undefined,
      not_enabled,
      is_manager: false,
    }
  })
}

/** Fetches one Meta Ad Account by id. */
export async function getMetaAdAccount(accessToken: string, adAccountId: string): Promise<MetaAdAccount> {
  const actId = formatMetaAdAccountId(adAccountId)
  const url = `${GRAPH_BASE}/${actId}?fields=id,name,account_id,currency,timezone_name,account_status,amount_spent`
  const item = await metaGraphRequest<Record<string, unknown>>(url, {
    headers: { authorization: `Bearer ${accessToken}` },
  })

  const id = String(item.id ?? actId)
  const account_id = String(item.account_id ?? rawMetaAdAccountId(id))
  if (typeof item.currency !== 'string' || !item.currency) {
    throw new Error(`Meta Ad Account ${id} is missing required currency`)
  }
  if (typeof item.timezone_name !== 'string' || !item.timezone_name) {
    throw new Error(`Meta Ad Account ${id} is missing required timezone_name`)
  }
  if (typeof item.account_status !== 'number') {
    throw new Error(`Meta Ad Account ${id} is missing required account_status`)
  }

  return {
    id,
    account_id,
    name: String(item.name ?? account_id),
    currency: item.currency,
    timezone_name: item.timezone_name,
    account_status: item.account_status,
    amount_spent: typeof item.amount_spent === 'string' ? item.amount_spent : undefined,
  }
}

/** Connects the Meta Ad Account to the organization. */
export async function selectMetaAdAccount(
  env: CloudflareEnv,
  organizationId: string,
  account_id: string,
  adAccountId: string,
  adAccountName: string,
): Promise<string> {
  await requireRecordedManagedSpend(env.DB, env, organizationId)
  if (await readIntegration(env.DB, organizationId, 'meta_ads')) {
    throw new HTTPError({ statusCode: 409, message: 'Disconnect Meta Ads before connecting again.' })
  }

  const { accessToken } = await linkedAccountAccessToken(env, account_id)
  const targetId = formatMetaAdAccountId(adAccountId)
  const account = await getMetaAdAccount(accessToken, targetId)
  if (account.account_status !== 1) {
    throw new HTTPError({ statusCode: 422, message: 'That Meta Ad Account is not active or has been disabled.' })
  }

  const revision = await storeIntegration(env.DB, organizationId, 'meta_ads', {
    account_id: account_id,
    target_id: targetId,
    target_name: adAccountName || account.name,
  }, { revision: null })
  await publishManagedAdSpendWake(env, organizationId)
  return revision
}

/** Queries performance metrics for a given date range. */
export async function getMetaAdsPerformanceSummary(
  accessToken: string,
  adAccountId: string,
  startDate: string,
  endDate: string,
): Promise<MetaAdsPerformanceSummary> {
  const actId = formatMetaAdAccountId(adAccountId)
  const timeRange = JSON.stringify({ since: startDate, until: endDate })
  const params = new URLSearchParams({
    time_range: timeRange,
    fields: 'spend,impressions,reach,clicks,actions,account_currency',
  })

  const response = await metaGraphRequest<{ data?: Array<{ spend?: string; impressions?: string; reach?: string; clicks?: string; account_currency?: string; actions?: Array<{ action_type: string; value: string }> }> }>(
    `${GRAPH_BASE}/${actId}/insights?${params.toString()}`,
    { headers: { authorization: `Bearer ${accessToken}` } },
  )

  const row = response.data?.[0]
  const spendDollar = row?.spend ? parseFloat(row.spend) : 0
  const costCents = Math.round(spendDollar * 100)
  const impressions = row?.impressions ? parseInt(row.impressions, 10) : 0
  const reach = row?.reach ? parseInt(row.reach, 10) : 0
  const clicks = row?.clicks ? parseInt(row.clicks, 10) : 0

  let currency = row?.account_currency
  if (!currency) {
    const account = await getMetaAdAccount(accessToken, adAccountId)
    currency = account.currency
  }

  return {
    costCents,
    impressions,
    reach,
    clicks,
    conversions: metaConversions(row?.actions),
    currency,
  }
}

/** Reads a campaign to check its owning ad account. */
export async function getMetaCampaignAccountId(accessToken: string, campaignId: string): Promise<string> {
  const response = await metaGraphRequest<{ account_id?: string }>(
    `${GRAPH_BASE}/${campaignId}?fields=account_id`,
    { headers: { authorization: `Bearer ${accessToken}` } },
  )
  if (!response.account_id) throw new HTTPError({ statusCode: 404, message: 'Campaign not found in Meta' })
  return response.account_id
}

/** Lists every campaign under the connected Ad Account. */
export async function listMetaAdsCampaigns(accessToken: string, adAccountId: string): Promise<MetaAdsCampaign[]> {
  const params = new URLSearchParams({ fields: 'id,name,status,objective,daily_budget,lifetime_budget,created_time', limit: '100' })
  const rows = await graphPages<{ id: string; name: string; status: string; objective?: string; daily_budget?: string; lifetime_budget?: string; created_time: string }>(
    `${GRAPH_BASE}/${formatMetaAdAccountId(adAccountId)}/campaigns?${params}`, accessToken)
  return rows.map(item => ({
    id: item.id,
    name: item.name,
    status: item.status,
    objective: item.objective,
    dailyBudget: item.daily_budget,
    lifetimeBudget: item.lifetime_budget,
    createdTime: item.created_time,
  }))
}

export interface MetaAdsDelivery { costMicros: number; impressions: number; clicks: number; conversions: number }

/**
 * Insights → Meta Ads, read live from Meta and never stored: the account's totals for the range (reach is not a sum of days), each day Meta
 * reported delivery on, and every campaign, newest first, with what it delivered in the range: Meta returns no row for a campaign that
 * delivered nothing, so one made today is listed at zero.
 * Spend is in micros of the account's currency; Meta's days are the ad account's own
 * (https://developers.facebook.com/docs/marketing-api/insights/parameters).
 */
export async function getMetaAdsInsights(accessToken: string, adAccountId: string, startDate: string, endDate: string) {
  const actId = formatMetaAdAccountId(adAccountId)
  const delivery = (row: { spend?: string; impressions?: string; clicks?: string; actions?: MetaActions }): MetaAdsDelivery => ({
    costMicros: Math.round(parseFloat(row.spend ?? '0') * 1_000_000),
    impressions: parseInt(row.impressions ?? '0', 10),
    clicks: parseInt(row.clicks ?? '0', 10),
    conversions: metaConversions(row.actions),
  })
  const insights = (params: Record<string, string>) => `${GRAPH_BASE}/${actId}/insights?${new URLSearchParams({
    time_range: JSON.stringify({ since: startDate, until: endDate }), fields: 'spend,impressions,clicks,actions', limit: '500', ...params })}`
  type Row = { date_start: string; campaign_id?: string; spend?: string; impressions?: string; clicks?: string; actions?: MetaActions }
  const [account, summary, days, byCampaign, campaigns] = await Promise.all([
    getMetaAdAccount(accessToken, actId),
    getMetaAdsPerformanceSummary(accessToken, actId, startDate, endDate),
    graphPages<Row>(insights({ time_increment: '1' }), accessToken),
    graphPages<Row>(insights({ level: 'campaign', fields: 'campaign_id,spend,impressions,clicks,actions' }), accessToken),
    listMetaAdsCampaigns(accessToken, actId),
  ])
  const delivered = new Map(byCampaign.map(row => [row.campaign_id, delivery(row)]))
  const none: MetaAdsDelivery = { costMicros: 0, impressions: 0, clicks: 0, conversions: 0 }
  return {
    account: { id: account.id, name: account.name, currency: account.currency },
    totals: { costMicros: summary.costCents * 10_000, impressions: summary.impressions, reach: summary.reach, clicks: summary.clicks, conversions: summary.conversions },
    days: days.map(row => ({ date: row.date_start, ...delivery(row) })),
    campaigns: campaigns.filter(campaign => campaign.status !== 'DELETED').sort((a, b) => Date.parse(b.createdTime) - Date.parse(a.createdTime))
      .map(campaign => ({ id: campaign.id, name: campaign.name, status: campaign.status, ...delivered.get(campaign.id) ?? none })),
  }
}

/** The connected Meta Ad Account's insights for the range, or why there are none and where to fix it. */
export async function loadMetaAdsInsights(env: CloudflareEnv, organizationId: string, range: { startDate: string; endDate: string }, locale: string) {
  const connection = await readIntegration(env.DB, organizationId, 'meta_ads')
  if (!connection) return { status: 'not_connected' as const, message: platformText(locale, 'cms.insights_no_meta_ad_account_is_connected_connect_one_in_menu_integrations_meta_ads') }
  if (!await readLinkedAccount(env, connection.account_id)) return { status: 'account_unlinked' as const, message: platformText(locale, 'cms.insights_the_facebook_login_this_connection_was_made_through_is_no_longer_linked_connect_meta_ads_again') }
  const { accessToken } = await linkedAccountAccessToken(env, connection.account_id)
  return { status: 'connected' as const, name: connection.target_name, ...await getMetaAdsInsights(accessToken, connection.target_id, range.startDate, range.endDate) }
}

/** Creates a new campaign in PAUSED status with special ad category NONE. */
export async function createMetaAdsCampaign(
  accessToken: string,
  adAccountId: string,
  input: { name: string; dailyBudgetCents?: number; objective?: string },
): Promise<{ id: string }> {
  const actId = formatMetaAdAccountId(adAccountId)
  const fields: Record<string, string | number | undefined> = {
    name: input.name,
    objective: input.objective ?? 'OUTCOME_TRAFFIC',
    status: 'PAUSED',
    special_ad_categories: JSON.stringify([]),
  }
  if (input.dailyBudgetCents && input.dailyBudgetCents > 0) {
    fields.daily_budget = input.dailyBudgetCents
  }

  const response = await metaGraphRequest<{ id?: string }>(
    `${GRAPH_BASE}/${actId}/campaigns`,
    {
      ...formBody(fields),
      headers: { authorization: `Bearer ${accessToken}` },
    },
  )

  if (!response.id) throw new Error('Meta did not return a campaign ID')
  return { id: response.id }
}

/** Updates campaign status or daily budget. */
export async function updateMetaAdsCampaign(
  accessToken: string,
  campaignId: string,
  input: { status?: 'ACTIVE' | 'PAUSED'; dailyBudgetCents?: number },
): Promise<{ success: boolean }> {
  const fields: Record<string, string | number | undefined> = {}
  if (input.status) fields.status = input.status
  if (input.dailyBudgetCents !== undefined && input.dailyBudgetCents > 0) {
    fields.daily_budget = input.dailyBudgetCents
  }

  const response = await metaGraphRequest<{ success?: boolean }>(
    `${GRAPH_BASE}/${campaignId}`,
    {
      ...formBody(fields),
      headers: { authorization: `Bearer ${accessToken}` },
    },
  )

  return { success: response.success === true }
}
