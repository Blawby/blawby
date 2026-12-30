import { platformText } from '~/shared/platform-locales'
import { linkedAccountAccessToken, readLinkedAccount, type CloudflareEnv } from '~/server/utils/auth'
import { readIntegration } from '~/server/utils/organization-integrations'
import { parseAnalyticsRange, resolveOrganizationAnalyticsContext } from '~/server/utils/analytics-calendar'
import { getGoogleAdsCustomer, getGoogleAdsPerformanceSummary, listGoogleAdsCampaigns } from '~/server/utils/google-ads'
import { listServices } from '~/server/utils/organization-services'
import type { GoogleAdsInsights } from '~/shared/google-ads-insights'

/**
 * Insights → Google Ads: the connected account's spend, clicks, impressions and
 * conversions for the range, in the organization's calendar days, plus its
 * campaigns by spend. Google's own failures are thrown with its message.
 */
export async function loadGoogleAdsInsights(env: CloudflareEnv, organizationId: string, query: { startDate?: string; endDate?: string; locale?: string; previous?: { startDate: string; endDate: string } }): Promise<GoogleAdsInsights & { previous_days?: Awaited<ReturnType<typeof getGoogleAdsPerformanceSummary>>['days'] }> {
  const connection = await readIntegration(env.DB, organizationId, 'google_ads')
  if (!connection) return { status: 'not_connected', message: platformText(query.locale ?? 'en', 'cms.insights_no_google_ads_account_is_connected_connect_one_in_menu_integrations_google_ads') }
  const account = await readLinkedAccount(env, connection.account_id)
  if (!account) return { status: 'account_unlinked', message: platformText(query.locale ?? 'en', 'cms.insights_the_google_login_this_connection_was_made_through_is_no_longer_linked_connect_google_ads_again') }
  const context = await resolveOrganizationAnalyticsContext(env.DB, organizationId)
  const range = parseAnalyticsRange({ startDate: query.startDate, endDate: query.endDate, timeZone: context.timezone, now: new Date() })
  const { accessToken } = await linkedAccountAccessToken(env, connection.account_id)
  // The currency is the account's, read on its own: a quiet range returns no metric rows at all.
  const [customer, summary, campaigns, services, previous] = await Promise.all([
    getGoogleAdsCustomer(accessToken, env.GOOGLE_ADS_DEVELOPER_TOKEN, connection.target_id),
    getGoogleAdsPerformanceSummary(accessToken, env.GOOGLE_ADS_DEVELOPER_TOKEN, connection.target_id, range.startDate, range.endDate),
    listGoogleAdsCampaigns(accessToken, env.GOOGLE_ADS_DEVELOPER_TOKEN, connection.target_id, 'ALL', { startDate: range.startDate, endDate: range.endDate }),
    listServices(env.DB, organizationId),
    query.previous ? getGoogleAdsPerformanceSummary(accessToken, env.GOOGLE_ADS_DEVELOPER_TOKEN, connection.target_id, query.previous.startDate, query.previous.endDate) : undefined,
  ])
  return {
    status: 'connected',
    customer: { id: connection.target_id, name: connection.target_name, currency: customer.currencyCode },
    period: { startDate: range.startDate, endDate: range.endDate },
    totals: { costMicros: summary.costMicros, clicks: summary.clicks, impressions: summary.impressions, conversions: summary.conversions, averageCpcMicros: summary.averageCpcMicros },
    days: summary.days,
    ...(previous ? { previous_days: previous.days } : {}),
    // A removed campaign belongs in the range only by what it spent there.
    campaigns: campaigns
      .filter(campaign => campaign.status !== 'REMOVED' || campaign.costMicros > 0 || campaign.clicks > 0 || campaign.impressions > 0)
      .map(campaign => ({ id: campaign.id, name: campaign.name, status: campaign.status, costMicros: campaign.costMicros, clicks: campaign.clicks, impressions: campaign.impressions, conversions: campaign.conversions }))
      .sort((a, b) => b.costMicros - a.costMicros),
    managed: services.managed_ads !== null,
  }
}
