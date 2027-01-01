import { HTTPError } from 'nitro'
import type { McpToolDefinition } from './shared'
import { organizationTool } from './shared'
import type { McpExecutorContext } from './execution'
import { NOT_HANDLED, optionalString, requiredBoolean, requiredString } from './execution'
import { integrationNotConnected, readIntegration } from '~/server/utils/organization-integrations'
import { linkedAccountAccessToken } from '~/server/utils/auth'
import { executeBatch } from '~/server/db'
import { publishBusinessInvalidation } from '~/server/cloudflare/guest-inbox-events'
import { organizationEventQuery, type OrganizationEventType } from '~/server/utils/organization-events'
import {
  addGoogleAdsKeywords,
  createGoogleAdsAdGroup,
  createGoogleAdsResponsiveSearchAd,
  listGoogleAdsCampaigns,
  getGoogleAdsCampaignDetail,
  createGoogleAdsSearchCampaign,
  duplicateGoogleAdsSearchCampaign,
  assignGoogleAdsBudget,
  readGoogleAdsCampaignBudgets,
  validateGoogleAdsCampaignDuplicate,
  validateGoogleAdsBudgetAssignment,
  type DuplicateSearchCampaignInput,
  type AssignGoogleAdsBudgetInput,
  listGoogleAdsAds,
  listGoogleAdsKeywords,
  listGoogleAdsSitelinks,
  updateGoogleAdsAdGroup,
  updateGoogleAdsCampaign,
  updateGoogleAdsConversionAction,
  updateGoogleAdsKeywords,
  updateGoogleAdsResponsiveSearchAd,
  upsertGoogleAdsCampaignSitelinks,
  getGoogleAdsCustomer,
  getGoogleAdsReport,
  GOOGLE_ADS_REPORTS,
  GOOGLE_ADS_IMPRESSION_SHARE_LOCATIONS,
  type GoogleAdsReport,
  type KeywordSpec,
  validateGoogleAdsSearchCampaign,
  validateGoogleAdsCampaignUpdate,
  type CreateSearchCampaignInput,
  type UpdateGoogleAdsCampaignInput,
} from '~/server/utils/google-ads'

import { getCampaignBiddingSettings, getCampaignDeliveryDiagnostics, getConversionTrackingHealth, listConversionActions, queryGoogleAdsChangeHistory } from '~/server/utils/google-ads-diagnostics'
import { calendarDateSchema } from '~/utils/timezone'

const string = { type: 'string' }
const nullableString = { type: ['string', 'null'] }
const nullableNumber = { type: ['number', 'null'] }
const number = { type: 'number' }
const boolean = { type: 'boolean' }
const nullableBoolean = { type: ['boolean', 'null'] }
const array = (items: Record<string, unknown>) => ({ type: 'array', items })
const object = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false })
const reportedDateRange = { start_date: calendarDateSchema, end_date: calendarDateSchema }
const campaignIdInput = { type: 'string', pattern: '^\\d+$', description: 'From list_google_ads_campaigns.' }
const reportIdentity = { customer_id: string, start_date: string, end_date: string, time_zone: nullableString }
const campaignIdentity = { customer_id: string, campaign_id: string, campaign_name: nullableString }
const targetingCriterion = { criterion_id: nullableString, type: nullableString, status: nullableString, negative: boolean, resource: nullableString }
const targetingRestrictions = array(object({ dimension: nullableString, observation_only: boolean }))
const searchShare = { ...nullableNumber, description: 'Google’s reported fraction. Below-10% and above-90% values may be reported as the provider’s bounds, and absent metrics are null.' }
const validateOnlyInput = { type: 'boolean', description: 'Google checks the change without making it.' }
const biddingInput = (description: string) => ({
  description,
  oneOf: [
    object({ type: { type: 'string', enum: ['MAXIMIZE_CLICKS', 'MAXIMIZE_CONVERSIONS'] } }),
    object({
      type: { type: 'string', enum: ['TARGET_IMPRESSION_SHARE'] },
      location: { type: 'string', enum: [...GOOGLE_ADS_IMPRESSION_SHARE_LOCATIONS] },
      location_fraction_micros: { type: 'integer', minimum: 1, maximum: 1000000, description: 'Share in micros: 750000 is 75%.' },
      cpc_bid_ceiling_micros: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: 'Maximum CPC in account currency micros.' },
    }),
  ],
})
const campaignBudgetReadback = object({
  campaign_id: string, name: nullableString, status: nullableString, bidding_strategy_type: nullableString, portfolio_strategy: nullableString,
  budget_id: nullableString, budget_name: nullableString, daily_budget_micros: nullableNumber, shared_budget: boolean,
  budget_campaign_ids: { ...array(string), description: 'Every campaign not removed that uses this budget.' },
})
const deliveryMetrics = object({
  impressions: number, clicks: number, cost_micros: number, conversions: number, search_impression_share: searchShare,
  search_rank_lost_impression_share: searchShare, search_budget_lost_impression_share: searchShare,
})

const biddingSettings = object({ ...campaignIdentity, currency: nullableString, strategy_type: nullableString, system_status: nullableString,
  portfolio_strategy: nullableString, portfolio_name: nullableString, portfolio_owner_customer_id: nullableString,
  target_cpa_micros: nullableNumber, target_roas: nullableNumber, cpc_bid_ceiling_micros: nullableNumber,
  impression_share_target_micros: nullableNumber, impression_share_location: nullableString,
})

const googleAdsDiagnosticsTools = [
  organizationTool({
    name: 'query_google_ads_change_history', domain: 'google_ads', minimumRole: 'admin',
    description: 'Read who changed what in Google Ads in the last 30 days, with before and after.',
    inputSchema: { ...reportedDateRange, limit: { type: 'integer', minimum: 1, maximum: 500, default: 100 } },
    required: ['start_date', 'end_date'],
    outputSchema: object({ ...reportIdentity, has_more: boolean, changes: array(object({
      resource_name: string, changed_at: { type: 'string', description: 'Google’s local timestamp in the returned account time_zone.' },
      actor_email: nullableString, client_type: nullableString, resource_type: nullableString, changed_resource: nullableString,
      operation: nullableString, campaign: nullableString, ad_group: nullableString, changed_fields: array(string),
      old_resource: { type: ['object', 'null'], additionalProperties: true }, new_resource: { type: ['object', 'null'], additionalProperties: true },
    })) }),
  }),
  organizationTool({
    name: 'get_campaign_delivery_diagnostics', domain: 'google_ads', minimumRole: 'admin',
    description: 'Read why a Google Ads campaign is or isn’t showing: its current eligibility, budget, targeting and ad policy status, and its traffic and lost impression share for the dates.',
    inputSchema: { campaign_id: campaignIdInput, ...reportedDateRange },
    required: ['campaign_id', 'start_date', 'end_date'],
    outputSchema: object({ ...campaignIdentity, ...reportIdentity, currency: nullableString, account_status: nullableString,
      status: nullableString, primary_status: nullableString, primary_status_reasons: array(string),
      keyword_match_type: nullableString, ai_max_enabled: nullableBoolean, broad_match_migration_date_time: nullableString,
      budget_id: nullableString, daily_budget_micros: nullableNumber, shared_budget: nullableBoolean, budget_reference_count: nullableNumber,
      positive_geo_target_type: nullableString, negative_geo_target_type: nullableString, targeting_restrictions: targetingRestrictions,
      metrics: { ...deliveryMetrics, type: ['object', 'null'] },
      campaign_criteria: array(object({ ...targetingCriterion, radius: nullableNumber, radius_units: nullableString })),
      ad_group_criteria: array(object({ ...targetingCriterion, ad_group_id: nullableString })), more_criteria: boolean,
      ads: array(object({ ad_group_id: nullableString, ad_id: nullableString, status: nullableString, approval_status: nullableString,
        review_status: nullableString, policy_topics: array(string), targeting_restrictions: targetingRestrictions })),
      more_ads: boolean,
    }),
  }),
  organizationTool({
    name: 'list_conversion_actions', domain: 'google_ads', minimumRole: 'admin',
    description: 'Read Google Ads conversion actions: linked GA4 event, status, and whether each is primary.',
    outputSchema: object({ customer_id: string, has_more: boolean, actions: array(object({
      id: string, resource_name: string, name: nullableString, status: nullableString, type: nullableString, category: nullableString,
      origin: nullableString, primary_for_goal: nullableBoolean, include_in_conversions_metric: nullableBoolean,
      ga4_event_name: nullableString, ga4_property_id: nullableString,
    })) }),
  }),
  organizationTool({
    name: 'get_conversion_tracking_health', domain: 'google_ads', minimumRole: 'admin',
    description: 'Read Google Ads conversion tracking setup, account goals and conversion counts for the dates.',
    inputSchema: reportedDateRange, required: ['start_date', 'end_date'],
    outputSchema: object({ ...reportIdentity, auto_tagging_enabled: nullableBoolean, tracking_status: nullableString, conversion_customer: nullableString,
      account_goals: array(object({ category: nullableString, origin: nullableString, biddable: boolean })),
      activity: array(object({ conversion_action: nullableString, name: nullableString, conversions: number, all_conversions: number })), more_activity: boolean,
    }),
  }),
]

async function resolveGoogleAdsCredentials(ctx: McpExecutorContext) {
  const integration = await readIntegration(ctx.organization.db, ctx.organization.organizationId, 'google_ads')
  if (!integration || !integration.account_id || !integration.target_id) {
    throw integrationNotConnected('google_ads')
  }

  const { accessToken } = await linkedAccountAccessToken(ctx.organization.env, integration.account_id)
  const developerToken = ctx.organization.env.GOOGLE_ADS_DEVELOPER_TOKEN
  const customerId = integration.target_id

  return { accessToken, developerToken, customerId, integration }
}

/** Calendar days in the account's time zone: both or neither, unless the report needs them. */
function reportRange(args: Record<string, unknown>, required: boolean): { startDate: string; endDate: string } | null {
  const startDate = optionalString(args, 'start_date')
  const endDate = optionalString(args, 'end_date')
  if (!startDate && !endDate && !required) return null
  if (!startDate || !endDate) throw new HTTPError({ statusCode: 400, statusMessage: 'Supply start_date and end_date together (YYYY-MM-DD).' })
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/u.test(endDate) || startDate > endDate) {
    throw new HTTPError({ statusCode: 400, statusMessage: 'start_date and end_date must be YYYY-MM-DD with start_date on or before end_date.' })
  }
  return { startDate, endDate }
}

export const GOOGLE_ADS_TOOLS: McpToolDefinition[] = [
  ...googleAdsDiagnosticsTools,
  organizationTool({
    name: 'list_google_ads_campaigns',
    description: 'List up to 100 campaigns, most spend first, with budget, spend, clicks and conversions: for the dates given, or all time.',
    domain: 'google_ads',
    minimumRole: 'admin',
    inputSchema: {
      status: {
        type: 'string',
        enum: ['ENABLED', 'PAUSED', 'ALL'],
        description: 'Default ALL (not removed).',
      },
      start_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Account time zone. Requires end_date.' },
      end_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Inclusive. Requires start_date.' },
    },
    outputSchema: {
      type: 'object',
      properties: {
        customer_id: { type: 'string' },
        currency: { type: 'string', description: 'Connected account currency; budget and spend micros are millionths of this currency.' },
        time_zone: { type: 'string', description: 'The account time zone the dates are in.' },
        start_date: { type: ['string', 'null'] },
        end_date: { type: ['string', 'null'] },
        campaigns: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              status: { type: 'string' },
              channelType: { type: 'string' },
              budgetAmountMicros: { type: 'number' },
              budgetId: { type: ['string', 'null'] },
              clicks: { type: 'number' },
              impressions: { type: 'number' },
              costMicros: { type: 'number' },
              conversions: { type: 'number' },
            },
            required: ['id', 'name', 'status', 'channelType', 'budgetAmountMicros', 'clicks', 'impressions', 'costMicros', 'conversions'],
          },
        },
      },
      required: ['customer_id', 'currency', 'time_zone', 'start_date', 'end_date', 'campaigns'],
    },
  }),
  organizationTool({
    name: 'get_google_ads_campaign',
    description: 'Read one Google Ads campaign: its status, budget, bidding strategy and targets, ad groups, keywords, responsive search ad copy and destination URLs.',
    domain: 'google_ads',
    minimumRole: 'admin',
    required: ['campaign_id'],
    inputSchema: {
      campaign_id: {
        type: 'string',
        pattern: '^[0-9]+$',
        description: 'Numeric Google Ads campaign ID.',
      },
    },
    outputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        currency: { type: 'string', description: 'Connected account currency; budget and spend micros are millionths of this currency.' },
        name: { type: 'string' },
        status: { type: 'string' },
        channelType: { type: 'string' },
        budgetAmountMicros: { type: 'number' },
        bidding: biddingSettings,
        budgetId: { type: ['string', 'null'] },
        clicks: { type: 'number' },
        impressions: { type: 'number' },
        costMicros: { type: 'number' },
        conversions: { type: 'number' },
        adGroups: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              status: { type: 'string' },
            },
            required: ['id', 'name', 'status'],
          },
        },
        keywords: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              text: { type: 'string' },
              matchType: { type: 'string' },
              status: { type: ['string', 'null'] },
              negative: { type: 'boolean' },
            },
            required: ['text', 'matchType', 'status', 'negative'],
          },
        },
        headlines: { type: 'array', items: { type: 'string' } },
        descriptions: { type: 'array', items: { type: 'string' } },
        finalUrls: { type: 'array', items: { type: 'string' } },
      },
      required: ['id', 'currency', 'name', 'status', 'channelType', 'budgetAmountMicros', 'clicks', 'impressions', 'costMicros', 'conversions', 'adGroups', 'keywords', 'headlines', 'descriptions', 'finalUrls'],
    },
  }),
  organizationTool({
    name: 'query_google_ads_report',
    description: 'Read a Google Ads report for chosen days: campaign_daily, search_terms, keywords, landing_pages or geography. Spend is in micros. Google leaves out rare search terms.',
    domain: 'google_ads',
    minimumRole: 'admin',
    required: ['report', 'start_date', 'end_date'],
    inputSchema: {
      report: { type: 'string', enum: [...GOOGLE_ADS_REPORTS], description: 'search_terms: what people searched; keywords: what matched.' },
      start_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Account time zone.' },
      end_date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Last day, inclusive.' },
      campaign_id: { type: 'string', pattern: '^[0-9]+$', description: 'Only this campaign.' },
      limit: { type: 'integer', minimum: 1, maximum: 10000, description: 'Default 100, most clicks first.' },
    },
    outputSchema: {
      type: 'object',
      properties: {
        customer_id: { type: 'string' },
        currency: { type: 'string', description: 'Connected account currency; costMicros are millionths of it.' },
        time_zone: { type: 'string' },
        report: { type: 'string' },
        start_date: { type: 'string' },
        end_date: { type: 'string' },
        rows: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              text: { type: 'string', description: 'The campaign, search term, keyword, landing page URL or country.' },
              detail: { type: ['string', 'null'], description: 'keywords: match type; search_terms: whether the term was added or excluded; geography: physical presence or area of interest.' },
              date: { type: ['string', 'null'], description: 'campaign_daily: the day.' },
              campaignId: { type: ['string', 'null'] },
              campaignName: { type: ['string', 'null'] },
              adGroupId: { type: ['string', 'null'] },
              impressions: { type: 'number' },
              clicks: { type: 'number' },
              costMicros: { type: 'number' },
              conversions: { type: 'number' },
              conversionsValue: { type: 'number' },
            },
            required: ['text', 'detail', 'date', 'campaignId', 'campaignName', 'adGroupId', 'impressions', 'clicks', 'costMicros', 'conversions', 'conversionsValue'],
          },
        },
      },
      required: ['customer_id', 'currency', 'time_zone', 'report', 'start_date', 'end_date', 'rows'],
    },
  }),
  organizationTool({
    name: 'create_google_ads_search_campaign',
    description: 'Create a Search campaign with one ad group and one responsive search ad. ENABLED starts spending the daily budget; PAUSED does not. Every call creates another campaign.',
    domain: 'google_ads',
    minimumRole: 'admin',
    requiredEntitlement: 'google_ads_management',
    required: ['name', 'daily_budget_micros', 'target_url', 'keywords', 'headlines', 'descriptions'],
    inputSchema: {
      name: {
        type: 'string',
        minLength: 1,
        pattern: '^[\\s\\S]*\\S[\\s\\S]*$',
        description: 'Campaign name.',
      },
      daily_budget_micros: {
        type: 'integer',
        minimum: 1000000,
        description: 'Account currency micros: 10000000 is 10.',
      },
      target_url: {
        type: 'string',
        description: 'Landing page, http(s).',
      },
      keywords: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            text: { type: 'string', minLength: 1 },
            match_type: { type: 'string', enum: ['EXACT', 'PHRASE', 'BROAD'] },
          },
          required: ['text'],
        },
        description: 'match_type defaults to PHRASE.',
      },
      headlines: {
        type: 'array',
        items: { type: 'string', minLength: 1, maxLength: 30 },
        minItems: 3,
        maxItems: 15,
        uniqueItems: true,
        description: '3 to 15, 30 characters each.',
      },
      descriptions: {
        type: 'array',
        items: { type: 'string', minLength: 1, maxLength: 90 },
        minItems: 2,
        maxItems: 4,
        uniqueItems: true,
        description: '2 to 4, 90 characters each.',
      },
      status: { type: 'string', enum: ['ENABLED', 'PAUSED'], description: 'Initial campaign status. Defaults to PAUSED.' },
      bidding: biddingInput('Defaults to MAXIMIZE_CLICKS. MAXIMIZE_CONVERSIONS has no target CPA.'),
      location_ids: {
        type: 'array',
        items: { type: 'string', pattern: '^[0-9]+$' },
        uniqueItems: true,
        description: 'Google geo target IDs the advertiser asked for.',
      },
      contains_eu_political_advertising: {
        type: 'boolean',
        description: 'The advertiser’s own declaration. Omit unless they gave one.',
      },
    },
    outputSchema: {
      type: 'object',
      properties: {
        campaign_id: { type: 'string' },
        status: { type: 'string', enum: ['ENABLED', 'PAUSED'] },
      },
      required: ['campaign_id', 'status'],
    },
  }),
  organizationTool({
    name: 'update_google_ads_campaign',
    description: 'Pause or enable a campaign, or change its daily budget or bidding. A shared budget’s new amount applies to every campaign on it. Enabling or raising a budget can increase spend. budget_id comes from get_google_ads_campaign.',
    domain: 'google_ads',
    minimumRole: 'admin',
    requiredEntitlement: 'google_ads_management',
    required: ['campaign_id'],
    inputSchema: {
      anyOf: [{ required: ['status'] }, { required: ['bidding'] }, { required: ['budget_id', 'daily_budget_micros'] }],
      allOf: [{ dependentRequired: { budget_id: ['daily_budget_micros'], daily_budget_micros: ['budget_id'] } }],
      campaign_id: {
        type: 'string',
        pattern: '^[0-9]+$',
        description: 'Google Ads campaign ID to update.',
      },
      status: {
        type: 'string',
        enum: ['ENABLED', 'PAUSED'],
        description: 'New campaign status (ENABLED or PAUSED).',
      },
      budget_id: {
        type: 'string',
        pattern: '^[0-9]+$',
        description: 'From get_google_ads_campaign; a shared budget changes every campaign on it.',
      },
      daily_budget_micros: {
        type: 'integer',
        minimum: 1000000,
        description: 'In micros; needs budget_id.',
      },
      bidding: biddingInput('MAXIMIZE_CONVERSIONS has no target CPA.'),
      validate_only: validateOnlyInput,
    },
    outputSchema: {
      type: 'object',
      properties: {
        campaign_id: { type: 'string' },
        status: { type: ['string', 'null'] },
        budget_id: { type: ['string', 'null'] },
        daily_budget_micros: { type: ['integer', 'null'] },
        validate_only: { type: 'boolean' },
        campaign: { ...campaignBudgetReadback, type: ['object', 'null'], description: 'What Google reports after the change; null when validate_only.' },
        bidding: { type: ['object', 'null'], additionalProperties: true, description: 'Google’s bidding settings after the change, as get_google_ads_campaign reads them; null when validate_only.' },
      },
      required: ['campaign_id'],
    },
  }),
  organizationTool({
    name: 'duplicate_google_ads_search_campaign',
    description: 'Copy a Search campaign with all its settings, ad groups, keywords and ads. Its own budget is copied; a shared budget stays shared. Enabling the copy can spend budget. validate_only checks it first.',
    domain: 'google_ads',
    minimumRole: 'admin',
    requiredEntitlement: 'google_ads_management',
    required: ['source_campaign_id', 'name'],
    inputSchema: {
      source_campaign_id: { ...campaignIdInput, description: 'From list_google_ads_campaigns.' },
      name: { type: 'string', minLength: 1, maxLength: 255, pattern: '^[\\s\\S]*\\S[\\s\\S]*$', description: 'Unique in the account.' },
      status: { type: 'string', enum: ['ENABLED', 'PAUSED'], description: 'Defaults to the source’s.' },
      budget_id: { type: 'string', pattern: '^[0-9]+$', description: 'A shared budget; defaults to the source’s.' },
      bidding: biddingInput('Defaults to the source’s.'),
      validate_only: validateOnlyInput,
    },
    outputSchema: object({
      source_campaign_id: string,
      campaign_id: { ...nullableString, description: 'The new campaign; null when validate_only.' },
      validate_only: boolean,
      copies: { ...array(object({ resource_type: string, source: string, copy: nullableString })), description: 'Each source resource and the resource Google created from it.' },
      skipped: { ...array(object({ resource_type: string, source: string, reason: string })), description: 'Source settings the copy does not carry, and why.' },
      campaign: { ...campaignBudgetReadback, type: ['object', 'null'] },
      ad_groups: array(object({ ad_group_id: string, name: nullableString, status: nullableString })),
      ads: array(object({ ad_group_id: string, ad_id: string, status: nullableString })),
    }),
  }),
  organizationTool({
    name: 'assign_google_ads_campaign_budget',
    description: 'Move campaigns onto an existing budget (budget_id) or a new shared one. daily_budget_micros on an existing budget changes it for every campaign that uses it.',
    domain: 'google_ads',
    minimumRole: 'admin',
    requiredEntitlement: 'google_ads_management',
    required: ['campaign_ids'],
    inputSchema: {
      oneOf: [{ required: ['budget_id'] }, { required: ['name', 'daily_budget_micros'] }],
      campaign_ids: { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: { type: 'string', pattern: '^[0-9]+$' }, description: 'Campaigns to move.' },
      budget_id: { type: 'string', pattern: '^[0-9]+$', description: 'Existing budget; several campaigns need a shared one.' },
      name: { type: 'string', minLength: 1, maxLength: 255, description: 'Name for a new shared budget.' },
      daily_budget_micros: { type: 'integer', minimum: 1000000, description: 'Account currency micros, for a new budget or budget_id.' },
      validate_only: validateOnlyInput,
    },
    outputSchema: object({
      budget_id: { ...nullableString, description: 'The assigned budget; null when validate_only creates one.' },
      validate_only: boolean,
      campaigns: { ...array(campaignBudgetReadback), description: 'Each moved campaign as Google reports it afterwards; empty when validate_only.' },
    }),
  }),
  organizationTool({
    name: 'list_google_ads_ads', title: 'List responsive search ads in Google Ads',
    description: 'List responsive search ads with strength, approval, policy topics, URLs, copy and metrics.',
    domain: 'google_ads',
    minimumRole: 'admin',
    inputSchema: {
      campaign_id: campaignIdInput,
      ad_group_id: { type: 'string', pattern: '^[0-9]+$', description: 'Omits campaign-level negatives.' },
      status: { type: 'string', enum: ['ENABLED', 'PAUSED', 'ALL'], description: 'Default ALL non-removed ads.' },
    },
    outputSchema: object({
      customer_id: string,
      ads: array(object({
        campaignId: string, campaignName: string, adGroupId: string, adGroupName: string, adId: string, resourceName: string,
        status: string, adStrength: nullableString, approvalStatus: nullableString, reviewStatus: nullableString,
        policyTopics: array(string), finalUrls: array(string), path1: nullableString, path2: nullableString,
        headlines: array(string), descriptions: array(string),
        impressions: number, clicks: number, costMicros: number, conversions: number,
      })),
    }),
  }),
  organizationTool({
    name: 'list_google_ads_keywords',
    description: 'List keywords and negative keywords with criterion_id, match type, status and metrics.',
    domain: 'google_ads',
    minimumRole: 'admin',
    inputSchema: {
      campaign_id: campaignIdInput,
      ad_group_id: { type: 'string', pattern: '^[0-9]+$', description: 'Omits campaign-level negatives.' },
      status: { type: 'string', enum: ['ENABLED', 'PAUSED', 'ALL'], description: 'Default ALL non-removed keywords.' },
      include_negatives: { type: 'boolean', description: 'Include negative keywords (default true).' },
    },
    outputSchema: object({
      customer_id: string,
      keywords: array(object({
        scope: { type: 'string', enum: ['ad_group', 'campaign'] },
        criterionId: string, resourceName: string, campaignId: string, campaignName: string,
        adGroupId: nullableString, adGroupName: nullableString, text: string, matchType: string,
        status: string, negative: boolean, impressions: number, clicks: number, costMicros: number, conversions: number,
      })),
    }),
  }),
  organizationTool({
    name: 'create_google_ads_ad_group',
    description: 'Create a Search ad group in a campaign, optionally with keywords. Enabled in an active campaign, it can spend budget.',
    domain: 'google_ads',
    minimumRole: 'admin',
    requiredEntitlement: 'google_ads_management',
    required: ['campaign_id', 'name'],
    inputSchema: {
      campaign_id: campaignIdInput,
      name: { type: 'string', minLength: 1, maxLength: 255, description: 'Ad group name.' },
      status: { type: 'string', enum: ['ENABLED', 'PAUSED'], description: 'Default ENABLED.' },
      cpc_bid_micros: { type: 'integer', minimum: 10000, description: 'Optional max CPC bid in account micros.' },
      keywords: {
        type: 'array',
        maxItems: 50,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['text'],
          properties: {
            text: { type: 'string', minLength: 1, maxLength: 80 },
            match_type: { type: 'string', enum: ['EXACT', 'PHRASE', 'BROAD'] },
            negative: { type: 'boolean' },
            status: { type: 'string', enum: ['ENABLED', 'PAUSED'] },
          },
        },
      },
    },
    outputSchema: object({
      campaign_id: string, ad_group_id: string, resource_name: string, name: string, status: string, keyword_resource_names: array(string),
    }),
  }),
  organizationTool({
    name: 'update_google_ads_ad_group',
    description: 'Rename, pause or enable an ad group, or change its CPC bid.',
    domain: 'google_ads',
    minimumRole: 'admin',
    requiredEntitlement: 'google_ads_management',
    required: ['ad_group_id'],
    inputSchema: {
      ad_group_id: { type: 'string', pattern: '^[0-9]+$', description: 'Numeric Google Ads ad group ID.' },
      name: { type: 'string', minLength: 1, maxLength: 255 },
      status: { type: 'string', enum: ['ENABLED', 'PAUSED'] },
      cpc_bid_micros: { type: 'integer', minimum: 10000 },
    },
    outputSchema: object({ ad_group_id: string, resource_names: array(string) }),
  }),
  organizationTool({
    name: 'add_google_ads_keywords',
    description: 'Add keywords to an ad group (ad_group_id), or negative keywords to a campaign (campaign_id, negative: true on each).',
    domain: 'google_ads',
    minimumRole: 'admin',
    requiredEntitlement: 'google_ads_management',
    required: ['keywords'],
    inputSchema: {
      ad_group_id: { type: 'string', pattern: '^[0-9]+$', description: 'Or campaign_id, not both.' },
      campaign_id: { ...campaignIdInput, description: 'Campaign-level: every keyword must be negative.' },
      keywords: {
        type: 'array',
        minItems: 1,
        maxItems: 100,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['text'],
          properties: {
            text: { type: 'string', minLength: 1, maxLength: 80 },
            match_type: { type: 'string', enum: ['EXACT', 'PHRASE', 'BROAD'] },
            negative: { type: 'boolean' },
            status: { type: 'string', enum: ['ENABLED', 'PAUSED'] },
          },
        },
      },
    },
    outputSchema: object({ resource_names: array(string), added_count: { type: 'integer' } }),
  }),
  organizationTool({
    name: 'update_google_ads_keywords',
    description: 'Pause, enable or remove ad group keywords, or remove a campaign’s negative keywords. IDs come from list_google_ads_keywords.',
    domain: 'google_ads',
    minimumRole: 'admin',
    requiredEntitlement: 'google_ads_management',
    required: ['operations'],
    inputSchema: {
      operations: {
        type: 'array',
        minItems: 1,
        maxItems: 100,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['scope', 'parent_id', 'criterion_id', 'action'],
          properties: {
            scope: { type: 'string', enum: ['ad_group', 'campaign'] },
            parent_id: { type: 'string', pattern: '^[0-9]+$', description: 'The ad group or campaign ID.' },
            criterion_id: { type: 'string', pattern: '^[0-9]+$', description: 'From list_google_ads_keywords.' },
            action: { type: 'string', enum: ['update', 'remove'] },
            status: { type: 'string', enum: ['ENABLED', 'PAUSED'], description: 'To update an ad group keyword.' },
          },
        },
      },
    },
    outputSchema: object({ resource_names: array(string), updated_count: { type: 'integer' } }),
  }),
  organizationTool({
    name: 'create_google_ads_responsive_search_ad',
    description: 'Create a responsive search ad in an ad group: 3–15 headlines (30 characters each), 2–4 descriptions (90 each), optional path1/path2 (15 each).',
    domain: 'google_ads',
    minimumRole: 'admin',
    requiredEntitlement: 'google_ads_management',
    required: ['ad_group_id', 'final_url', 'headlines', 'descriptions'],
    inputSchema: {
      ad_group_id: { type: 'string', pattern: '^[0-9]+$', description: 'Numeric ad group ID.' },
      final_url: { type: 'string', format: 'uri', description: 'Destination landing page URL (http or https).' },
      path1: { type: 'string', maxLength: 15, description: 'Optional display URL path 1 (up to 15 chars).' },
      path2: { type: 'string', maxLength: 15, description: 'Optional display URL path 2 (up to 15 chars).' },
      headlines: { type: 'array', minItems: 3, maxItems: 15, items: { type: 'string', minLength: 1, maxLength: 30 } },
      descriptions: { type: 'array', minItems: 2, maxItems: 4, items: { type: 'string', minLength: 1, maxLength: 90 } },
      status: { type: 'string', enum: ['ENABLED', 'PAUSED'], description: 'Default ENABLED.' },
    },
    outputSchema: object({ ad_group_id: string, ad_id: string, resource_name: string, status: string }),
  }),
  organizationTool({
    name: 'update_google_ads_responsive_search_ad',
    description: 'Change a responsive search ad’s URL, paths, status, or its full list of headlines or descriptions. Google reviews new copy.',
    domain: 'google_ads',
    minimumRole: 'admin',
    requiredEntitlement: 'google_ads_management',
    required: ['ad_group_id', 'ad_id'],
    inputSchema: {
      ad_group_id: { type: 'string', pattern: '^[0-9]+$' },
      ad_id: { type: 'string', pattern: '^[0-9]+$' },
      status: { type: 'string', enum: ['ENABLED', 'PAUSED', 'REMOVED'] },
      final_url: { type: 'string', format: 'uri' },
      path1: { type: 'string', maxLength: 15 },
      path2: { type: 'string', maxLength: 15 },
      headlines: { type: 'array', minItems: 3, maxItems: 15, items: { type: 'string', minLength: 1, maxLength: 30 } },
      descriptions: { type: 'array', minItems: 2, maxItems: 4, items: { type: 'string', minLength: 1, maxLength: 90 } },
    },
    outputSchema: object({ ad_group_id: string, ad_id: string, resource_names: array(string) }),
  }),
  organizationTool({
    name: 'list_google_ads_sitelinks',
    description: 'List sitelinks and the campaigns they are on.',
    domain: 'google_ads',
    minimumRole: 'admin',
    inputSchema: {
      campaign_id: campaignIdInput,
    },
    outputSchema: object({
      customer_id: string,
      sitelinks: array(object({
        assetId: string, resourceName: string, linkText: string, description1: nullableString, description2: nullableString,
        finalUrls: array(string),
        campaignLinks: array(object({ campaignId: string, campaignName: string, campaignAssetResourceName: string, status: string })),
      })),
    }),
  }),
  organizationTool({
    name: 'upsert_google_ads_sitelinks',
    description: 'Create sitelinks on a campaign, attach existing ones by asset ID, or detach them by resource_name.',
    domain: 'google_ads',
    minimumRole: 'admin',
    requiredEntitlement: 'google_ads_management',
    required: ['campaign_id'],
    inputSchema: {
      campaign_id: campaignIdInput,
      create_and_attach: {
        type: 'array',
        maxItems: 20,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['link_text', 'final_url'],
          properties: {
            link_text: { type: 'string', minLength: 1, maxLength: 25 },
            description1: { type: 'string', maxLength: 35 },
            description2: { type: 'string', maxLength: 35 },
            final_url: { type: 'string', format: 'uri' },
          },
        },
      },
      attach_asset_ids: { type: 'array', maxItems: 20, items: { type: 'string', pattern: '^[0-9]+$' } },
      detach_resource_names: { type: 'array', maxItems: 20, items: { type: 'string', pattern: '^customers/[0-9]+/campaignAssets/[0-9]+~[0-9]+~SITELINK$' } },
    },
    outputSchema: object({ campaign_id: string, resource_names: array(string) }),
  }),
  organizationTool({
    name: 'update_google_ads_conversion_action',
    description: 'Rename a conversion action or make it primary or secondary.',
    domain: 'google_ads',
    minimumRole: 'admin',
    requiredEntitlement: 'google_ads_management',
    required: ['conversion_action_id'],
    inputSchema: {
      conversion_action_id: { type: 'string', pattern: '^[0-9]+$', description: 'From list_conversion_actions.' },
      primary_for_goal: { type: 'boolean', description: 'false: secondary.' },
      name: { type: 'string', minLength: 1, maxLength: 100 },
    },
    outputSchema: object({ conversion_action_id: string, resource_names: array(string) }),
  }),
]

async function recordGoogleAdsMutationEvent(
  ctx: McpExecutorContext,
  input: {
    customerId: string
    eventType: OrganizationEventType
    entityType: string
    entityId: string
    beforeState?: Record<string, unknown> | null
    afterState?: Record<string, unknown> | null
    requestId: string | null
    resourceNames: string[]
    changedFields?: string[]
    currency?: string | null
  },
) {
  const { db, env, organizationId, userId } = ctx.organization
  const event = organizationEventQuery({
    organizationId,
    actorId: userId,
    eventType: input.eventType,
    entityType: input.entityType,
    entityId: input.entityId,
    beforeState: input.beforeState ?? null,
    afterState: input.afterState ?? null,
    metadata: {
      provider: 'google_ads',
      customer_id: input.customerId,
      ...(input.currency !== undefined ? { currency: input.currency } : {}),
      ...(input.changedFields ? { changed_fields: input.changedFields } : {}),
      provider_request_id: input.requestId,
      provider_resource_names: input.resourceNames,
    },
  })
  try {
    await executeBatch(db, [event])
  } catch (cause) {
    throw new HTTPError({
      statusCode: 500,
      message: 'Google Ads saved the change, but Blawby could not record it. Check Google Ads before retrying.',
      data: { code: 'GOOGLE_ADS_ACTIVITY_WRITE_FAILED', committed: true, organization_id: organizationId },
      cause,
    })
  }
  // Publish after the activity write and before any provider readback can fail.
  await publishBusinessInvalidation({ GUEST_INBOX_HUBS: env.GUEST_INBOX_HUBS }, organizationId)
}

/** A read after Google committed a change: its failure names what Google already changed, so the caller does not retry it. */
async function readAfterCommit<T>(committed: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (error) {
    throw new Error(`${committed}, but reading it back failed: ${(error as Error).message}`, { cause: error })
  }
}

export async function handleGoogleAdsTools(ctx: McpExecutorContext): Promise<unknown> {
  const { toolName, args } = ctx

  if (toolName === 'list_google_ads_campaigns') {
    const { accessToken, developerToken, customerId } = await resolveGoogleAdsCredentials(ctx)
    const status = (optionalString(args, 'status') ?? undefined) as 'ENABLED' | 'PAUSED' | 'ALL' | undefined
    const range = reportRange(args, false)
    const [campaigns, account] = await Promise.all([listGoogleAdsCampaigns(accessToken, developerToken, customerId, status, range ?? undefined), getGoogleAdsCustomer(accessToken, developerToken, customerId)])
    return {
      customer_id: customerId,
      currency: account.currencyCode,
      time_zone: account.timeZone,
      start_date: range?.startDate ?? null,
      end_date: range?.endDate ?? null,
      campaigns,
    }
  }

  if (toolName === 'query_google_ads_report') {
    const { accessToken, developerToken, customerId } = await resolveGoogleAdsCredentials(ctx)
    const report = requiredString(args, 'report') as GoogleAdsReport
    if (!GOOGLE_ADS_REPORTS.includes(report)) throw new HTTPError({ statusCode: 400, statusMessage: `report must be one of ${GOOGLE_ADS_REPORTS.join(', ')}` })
    const range = reportRange(args, true)!
    const [rows, account] = await Promise.all([
      getGoogleAdsReport(accessToken, developerToken, customerId, { report, ...range, campaignId: optionalString(args, 'campaign_id'), limit: args.limit === undefined ? 100 : Number(args.limit) }),
      getGoogleAdsCustomer(accessToken, developerToken, customerId),
    ])
    return { customer_id: customerId, currency: account.currencyCode, time_zone: account.timeZone, report, start_date: range.startDate, end_date: range.endDate, rows }
  }

  if (toolName === 'get_google_ads_campaign') {
    const connection = await resolveGoogleAdsCredentials(ctx)
    const { accessToken, developerToken, customerId } = connection
    const campaignId = requiredString(args, 'campaign_id')
    const [campaign, bidding, account] = await Promise.all([getGoogleAdsCampaignDetail(accessToken, developerToken, customerId, campaignId), getCampaignBiddingSettings(connection, campaignId), getGoogleAdsCustomer(accessToken, developerToken, customerId)])
    return { ...campaign, bidding, currency: account.currencyCode }
  }

  if (googleAdsDiagnosticsTools.some(tool => tool.name === toolName)) {
    const connection = await resolveGoogleAdsCredentials(ctx)
    if (toolName === 'list_conversion_actions') return listConversionActions(connection)
    const range = { start_date: requiredString(args, 'start_date'), end_date: requiredString(args, 'end_date') }
    if (toolName === 'query_google_ads_change_history') return queryGoogleAdsChangeHistory(connection, range, Number(args.limit ?? 100))
    if (toolName === 'get_campaign_delivery_diagnostics') return getCampaignDeliveryDiagnostics(connection, requiredString(args, 'campaign_id'), range)
    return getConversionTrackingHealth(connection, range)
  }

  if (toolName === 'create_google_ads_search_campaign' || toolName === 'update_google_ads_campaign') {
    const creating = toolName === 'create_google_ads_search_campaign'
    const campaignId = creating ? null : requiredString(args, 'campaign_id')
    const status = (optionalString(args, 'status') ?? (creating ? 'PAUSED' : null)) as 'ENABLED' | 'PAUSED' | null
    const budgetId = creating ? null : optionalString(args, 'budget_id')
    const dailyBudget = args.daily_budget_micros === undefined ? null : Number(args.daily_budget_micros)
    const creation: CreateSearchCampaignInput | null = creating ? {
      name: requiredString(args, 'name'), dailyBudgetAmountMicros: Number(args.daily_budget_micros),
      targetUrl: requiredString(args, 'target_url'),
      keywords: ((args.keywords as Array<{ text: string; match_type?: 'EXACT' | 'PHRASE' | 'BROAD' }>) ?? []).map(keyword => ({ text: keyword.text, matchType: keyword.match_type ?? 'PHRASE' })),
      headlines: (args.headlines as string[]) ?? [], descriptions: (args.descriptions as string[]) ?? [], status: status ?? undefined,
      bidding: args.bidding as CreateSearchCampaignInput['bidding'],
      locationIds: args.location_ids as string[] | undefined,
      containsEuPoliticalAdvertising: args.contains_eu_political_advertising === undefined ? undefined : requiredBoolean(args, 'contains_eu_political_advertising'),
    } : null
    const update: UpdateGoogleAdsCampaignInput | null = creating ? null : {
      campaignId: campaignId!, status: status ?? undefined, budgetId: budgetId ?? undefined, dailyBudgetAmountMicros: dailyBudget ?? undefined,
      bidding: args.bidding as UpdateGoogleAdsCampaignInput['bidding'],
    }
    const validateOnly = !creating && args.validate_only === true
    // The same validation protects direct provider callers and runs here before any provider read.
    if (creation) validateGoogleAdsSearchCampaign(creation)
    else validateGoogleAdsCampaignUpdate(update!)
    const { accessToken, developerToken, customerId } = await resolveGoogleAdsCredentials(ctx)
    const account = await getGoogleAdsCustomer(accessToken, developerToken, customerId)
    if (creation && creation.containsEuPoliticalAdvertising === undefined && account.containsEuPoliticalAdvertising === 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING') {
      creation.containsEuPoliticalAdvertising = false
    }
    const before = campaignId ? await getGoogleAdsCampaignDetail(accessToken, developerToken, customerId, campaignId) : null
    if (budgetId && before?.budgetId !== budgetId) throw new HTTPError({ statusCode: 400, message: 'The budget does not belong to this campaign.' })
    const beforeBidding = update?.bidding ? await getCampaignBiddingSettings({ accessToken, developerToken, customerId }, campaignId!) : null
    const beforeState = before ? {
      name: before.name, status: before.status, budget_id: before.budgetId ?? null,
      daily_budget_micros: before.budgetId ? before.budgetAmountMicros : null, currency: account.currencyCode,
      ...beforeBidding ? { bidding: beforeBidding } : {},
    } : null
    const requestedState = creating ? {
      name: requiredString(args, 'name'), status, daily_budget_micros: dailyBudget,
      target_url: requiredString(args, 'target_url'), currency: account.currencyCode,
      bidding: creation?.bidding ?? { type: 'MAXIMIZE_CLICKS' },
    } : {
      ...beforeState,
      ...status ? { status } : {},
      ...budgetId ? { budget_id: budgetId, daily_budget_micros: dailyBudget } : {},
      ...update?.bidding ? { bidding: update.bidding } : {},
    }
    const changedFields = Object.keys(requestedState).filter(key => !beforeState || requestedState[key as keyof typeof requestedState] !== beforeState[key as keyof typeof beforeState])
    if (!creating && !validateOnly && !changedFields.length) return { campaign_id: campaignId, status, budget_id: budgetId, daily_budget_micros: dailyBudget, validate_only: false, campaign: null, bidding: null }
    let result: Record<string, unknown> & { campaign_id: string }
    let resourceNames: string[], requestId: string | null
    if (creating) {
      const created = await createGoogleAdsSearchCampaign(accessToken, developerToken, customerId, creation!)
      result = { campaign_id: created.campaignId, status: created.status }
      resourceNames = [created.resourceName, created.budgetResourceName, created.adGroupResourceName, created.adResourceName]
      requestId = created.requestId
    } else {
      const updated = await updateGoogleAdsCampaign(accessToken, developerToken, customerId, update!, { validateOnly })
      result = { campaign_id: campaignId!, status, budget_id: budgetId, daily_budget_micros: dailyBudget, validate_only: validateOnly, campaign: null, bidding: null }
      if (validateOnly) return result
      resourceNames = updated.resourceNames
      requestId = updated.requestId
    }
    await recordGoogleAdsMutationEvent(ctx, {
      customerId, eventType: creating ? 'google_ads.campaign_created' : 'google_ads.campaign_updated',
      entityType: 'google_ads_campaign', entityId: result.campaign_id, beforeState, afterState: requestedState,
      currency: account.currencyCode, changedFields, requestId, resourceNames,
    })
    if (creating) return result
    const connection = { accessToken, developerToken, customerId }
    const [[campaign], bidding] = await readAfterCommit(`Google Ads updated campaign ${campaignId}`, () => Promise.all([readGoogleAdsCampaignBudgets(connection, [campaignId!]), getCampaignBiddingSettings(connection, campaignId!)]))
    return { ...result, campaign, bidding }
  }

  if (toolName === 'duplicate_google_ads_search_campaign') {
    const input: DuplicateSearchCampaignInput = {
      sourceCampaignId: requiredString(args, 'source_campaign_id'), name: requiredString(args, 'name'),
      status: (optionalString(args, 'status') ?? undefined) as DuplicateSearchCampaignInput['status'],
      budgetId: optionalString(args, 'budget_id') ?? undefined, bidding: args.bidding as DuplicateSearchCampaignInput['bidding'],
      validateOnly: args.validate_only === true,
    }
    validateGoogleAdsCampaignDuplicate(input)
    const connection = await resolveGoogleAdsCredentials(ctx)
    const copied = await duplicateGoogleAdsSearchCampaign(connection, input)
    const result = { source_campaign_id: input.sourceCampaignId, campaign_id: copied.campaignId, validate_only: copied.validateOnly, copies: copied.copies, skipped: copied.skipped, campaign: null, ad_groups: [], ads: [] }
    if (!copied.campaignId) return result
    const campaignId = copied.campaignId
    await recordGoogleAdsMutationEvent(ctx, {
      customerId: connection.customerId, eventType: 'google_ads.campaign_duplicated', entityType: 'google_ads_campaign', entityId: campaignId,
      beforeState: { source_campaign_id: input.sourceCampaignId },
      afterState: { name: input.name, copies: copied.copies, skipped: copied.skipped },
      requestId: copied.requestId, resourceNames: copied.copies.flatMap(copy => copy.copy ? [copy.copy] : []),
    })
    const [[campaign], ads, detail] = await readAfterCommit(`Google Ads created campaign ${campaignId}`, () => Promise.all([
      readGoogleAdsCampaignBudgets(connection, [campaignId]),
      listGoogleAdsAds(connection, { campaignId }),
      getGoogleAdsCampaignDetail(connection.accessToken, connection.developerToken, connection.customerId, campaignId),
    ]))
    return {
      ...result, campaign,
      ad_groups: detail.adGroups.map(adGroup => ({ ad_group_id: adGroup.id, name: adGroup.name, status: adGroup.status })),
      ads: ads.map(ad => ({ ad_group_id: ad.adGroupId, ad_id: ad.adId, status: ad.status })),
    }
  }

  if (toolName === 'assign_google_ads_campaign_budget') {
    const input: AssignGoogleAdsBudgetInput = {
      campaignIds: args.campaign_ids as string[], budgetId: optionalString(args, 'budget_id') ?? undefined, name: optionalString(args, 'name') ?? undefined,
      dailyBudgetAmountMicros: args.daily_budget_micros === undefined ? undefined : Number(args.daily_budget_micros), validateOnly: args.validate_only === true,
    }
    validateGoogleAdsBudgetAssignment(input)
    const connection = await resolveGoogleAdsCredentials(ctx)
    const before = await readGoogleAdsCampaignBudgets(connection, input.campaignIds)
    const assigned = await assignGoogleAdsBudget(connection, input)
    if (assigned.validateOnly) return { budget_id: assigned.budgetId, validate_only: true, campaigns: [] }
    await recordGoogleAdsMutationEvent(ctx, {
      customerId: connection.customerId, eventType: 'google_ads.budget_assigned', entityType: 'google_ads_budget', entityId: assigned.budgetId!,
      beforeState: { campaigns: before }, afterState: { campaign_ids: input.campaignIds, budget_id: assigned.budgetId, daily_budget_micros: input.dailyBudgetAmountMicros ?? null },
      requestId: assigned.requestId, resourceNames: assigned.resourceNames,
    })
    const campaigns = await readAfterCommit(`Google Ads moved campaigns ${input.campaignIds.join(', ')} to budget ${assigned.budgetId}`, () => readGoogleAdsCampaignBudgets(connection, input.campaignIds))
    const moved = campaigns.filter(campaign => campaign.budget_id !== assigned.budgetId)
    if (moved.length) throw new Error(`Google Ads reports campaigns ${moved.map(campaign => campaign.campaign_id).join(', ')} on another budget after assigning budget ${assigned.budgetId}`)
    return { budget_id: assigned.budgetId, validate_only: false, campaigns }
  }

  if (toolName === 'list_google_ads_ads') {
    const connection = await resolveGoogleAdsCredentials(ctx)
    const ads = await listGoogleAdsAds(connection, {
      campaignId: optionalString(args, 'campaign_id') ?? undefined,
      adGroupId: optionalString(args, 'ad_group_id') ?? undefined,
      status: (optionalString(args, 'status') ?? undefined) as 'ENABLED' | 'PAUSED' | 'ALL' | undefined,
    })
    return { customer_id: connection.customerId, ads }
  }

  if (toolName === 'list_google_ads_keywords') {
    const connection = await resolveGoogleAdsCredentials(ctx)
    const keywords = await listGoogleAdsKeywords(connection, {
      campaignId: optionalString(args, 'campaign_id') ?? undefined,
      adGroupId: optionalString(args, 'ad_group_id') ?? undefined,
      status: (optionalString(args, 'status') ?? undefined) as 'ENABLED' | 'PAUSED' | 'ALL' | undefined,
      includeNegatives: typeof args.include_negatives === 'boolean' ? args.include_negatives : undefined,
    })
    return { customer_id: connection.customerId, keywords }
  }

  if (toolName === 'list_google_ads_sitelinks') {
    const connection = await resolveGoogleAdsCredentials(ctx)
    const sitelinks = await listGoogleAdsSitelinks(connection, {
      campaignId: optionalString(args, 'campaign_id') ?? undefined,
    })
    return { customer_id: connection.customerId, sitelinks }
  }

  if (toolName === 'create_google_ads_ad_group') {
    const connection = await resolveGoogleAdsCredentials(ctx)
    const keywords = ((args.keywords as Array<{ text: string; match_type?: 'EXACT' | 'PHRASE' | 'BROAD'; negative?: boolean; status?: 'ENABLED' | 'PAUSED' }>) ?? [])
      .map((kw): KeywordSpec => ({ text: kw.text, matchType: kw.match_type ?? 'PHRASE', negative: kw.negative, status: kw.status }))
    const created = await createGoogleAdsAdGroup(connection, {
      campaignId: requiredString(args, 'campaign_id'),
      name: requiredString(args, 'name'),
      status: (optionalString(args, 'status') ?? undefined) as 'ENABLED' | 'PAUSED' | undefined,
      cpcBidMicros: args.cpc_bid_micros === undefined ? undefined : Number(args.cpc_bid_micros),
      keywords,
    })
    await recordGoogleAdsMutationEvent(ctx, {
      customerId: connection.customerId,
      eventType: 'google_ads.ad_group_created',
      entityType: 'google_ads_ad_group',
      entityId: created.adGroupId,
      afterState: { campaign_id: created.campaignId, name: created.name, status: created.status },
      requestId: created.requestId,
      resourceNames: [created.resourceName, ...created.keywordResourceNames],
    })
    return {
      campaign_id: created.campaignId,
      ad_group_id: created.adGroupId,
      resource_name: created.resourceName,
      name: created.name,
      status: created.status,
      keyword_resource_names: created.keywordResourceNames,
    }
  }

  if (toolName === 'update_google_ads_ad_group') {
    const connection = await resolveGoogleAdsCredentials(ctx)
    const updated = await updateGoogleAdsAdGroup(connection, {
      adGroupId: requiredString(args, 'ad_group_id'),
      name: optionalString(args, 'name') ?? undefined,
      status: (optionalString(args, 'status') ?? undefined) as 'ENABLED' | 'PAUSED' | undefined,
      cpcBidMicros: args.cpc_bid_micros === undefined ? undefined : Number(args.cpc_bid_micros),
    })
    await recordGoogleAdsMutationEvent(ctx, {
      customerId: connection.customerId,
      eventType: 'google_ads.ad_group_updated',
      entityType: 'google_ads_ad_group',
      entityId: updated.adGroupId,
      afterState: args as Record<string, unknown>,
      requestId: updated.requestId,
      resourceNames: updated.resourceNames,
    })
    return { ad_group_id: updated.adGroupId, resource_names: updated.resourceNames }
  }

  if (toolName === 'add_google_ads_keywords') {
    const connection = await resolveGoogleAdsCredentials(ctx)
    const keywords = ((args.keywords as Array<{ text: string; match_type?: 'EXACT' | 'PHRASE' | 'BROAD'; negative?: boolean; status?: 'ENABLED' | 'PAUSED' }>) ?? [])
      .map((kw): KeywordSpec => ({ text: kw.text, matchType: kw.match_type ?? 'PHRASE', negative: kw.negative, status: kw.status }))
    const added = await addGoogleAdsKeywords(connection, {
      adGroupId: optionalString(args, 'ad_group_id') ?? undefined,
      campaignId: optionalString(args, 'campaign_id') ?? undefined,
      keywords,
    })
    await recordGoogleAdsMutationEvent(ctx, {
      customerId: connection.customerId,
      eventType: 'google_ads.keywords_added',
      entityType: 'google_ads_keyword',
      entityId: optionalString(args, 'ad_group_id') ?? requiredString(args, 'campaign_id'),
      afterState: { count: added.addedCount },
      requestId: added.requestId,
      resourceNames: added.resourceNames,
    })
    return { resource_names: added.resourceNames, added_count: added.addedCount }
  }

  if (toolName === 'update_google_ads_keywords') {
    const connection = await resolveGoogleAdsCredentials(ctx)
    const operations = ((args.operations as Array<{ scope: 'ad_group' | 'campaign'; parent_id: string; criterion_id: string; action: 'update' | 'remove'; status?: 'ENABLED' | 'PAUSED' }>) ?? [])
      .map(op => ({ scope: op.scope, parentId: op.parent_id, criterionId: op.criterion_id, action: op.action, status: op.status }))
    const updated = await updateGoogleAdsKeywords(connection, { operations })
    await recordGoogleAdsMutationEvent(ctx, {
      customerId: connection.customerId,
      eventType: 'google_ads.keywords_updated',
      entityType: 'google_ads_keyword',
      entityId: operations[0]?.parentId ?? 'batch',
      afterState: { count: updated.updatedCount },
      requestId: updated.requestId,
      resourceNames: updated.resourceNames,
    })
    return { resource_names: updated.resourceNames, updated_count: updated.updatedCount }
  }

  if (toolName === 'create_google_ads_responsive_search_ad') {
    const connection = await resolveGoogleAdsCredentials(ctx)
    const created = await createGoogleAdsResponsiveSearchAd(connection, {
      adGroupId: requiredString(args, 'ad_group_id'),
      finalUrl: requiredString(args, 'final_url'),
      path1: optionalString(args, 'path1') ?? undefined,
      path2: optionalString(args, 'path2') ?? undefined,
      headlines: (args.headlines as string[]) ?? [],
      descriptions: (args.descriptions as string[]) ?? [],
      status: (optionalString(args, 'status') ?? undefined) as 'ENABLED' | 'PAUSED' | undefined,
    })
    await recordGoogleAdsMutationEvent(ctx, {
      customerId: connection.customerId,
      eventType: 'google_ads.rsa_created',
      entityType: 'google_ads_ad',
      entityId: created.adId,
      afterState: { ad_group_id: created.adGroupId, status: created.status, final_url: args.final_url },
      requestId: created.requestId,
      resourceNames: [created.resourceName],
    })
    return { ad_group_id: created.adGroupId, ad_id: created.adId, resource_name: created.resourceName, status: created.status }
  }

  if (toolName === 'update_google_ads_responsive_search_ad') {
    const connection = await resolveGoogleAdsCredentials(ctx)
    const updated = await updateGoogleAdsResponsiveSearchAd(connection, {
      adGroupId: requiredString(args, 'ad_group_id'),
      adId: requiredString(args, 'ad_id'),
      status: (optionalString(args, 'status') ?? undefined) as 'ENABLED' | 'PAUSED' | 'REMOVED' | undefined,
      finalUrl: optionalString(args, 'final_url') ?? undefined,
      path1: args.path1 === undefined ? undefined : String(args.path1),
      path2: args.path2 === undefined ? undefined : String(args.path2),
      headlines: args.headlines as string[] | undefined,
      descriptions: args.descriptions as string[] | undefined,
    })
    await recordGoogleAdsMutationEvent(ctx, {
      customerId: connection.customerId,
      eventType: 'google_ads.rsa_updated',
      entityType: 'google_ads_ad',
      entityId: updated.adId,
      afterState: args as Record<string, unknown>,
      requestId: updated.requestId,
      resourceNames: updated.resourceNames,
    })
    return { ad_group_id: updated.adGroupId, ad_id: updated.adId, resource_names: updated.resourceNames }
  }

  if (toolName === 'upsert_google_ads_sitelinks') {
    const connection = await resolveGoogleAdsCredentials(ctx)
    const createAndAttach = ((args.create_and_attach as Array<{ link_text: string; description1?: string; description2?: string; final_url: string }>) ?? [])
      .map(sl => ({ linkText: sl.link_text, description1: sl.description1, description2: sl.description2, finalUrl: sl.final_url }))
    const updated = await upsertGoogleAdsCampaignSitelinks(connection, {
      campaignId: requiredString(args, 'campaign_id'),
      createAndAttach,
      attachAssetIds: args.attach_asset_ids as string[] | undefined,
      detachResourceNames: args.detach_resource_names as string[] | undefined,
    })
    await recordGoogleAdsMutationEvent(ctx, {
      customerId: connection.customerId,
      eventType: 'google_ads.sitelinks_updated',
      entityType: 'google_ads_campaign',
      entityId: updated.campaignId,
      afterState: { resource_names: updated.resourceNames },
      requestId: updated.requestId,
      resourceNames: updated.resourceNames,
    })
    return { campaign_id: updated.campaignId, resource_names: updated.resourceNames }
  }

  if (toolName === 'update_google_ads_conversion_action') {
    const connection = await resolveGoogleAdsCredentials(ctx)
    const updated = await updateGoogleAdsConversionAction(connection, {
      conversionActionId: requiredString(args, 'conversion_action_id'),
      primaryForGoal: typeof args.primary_for_goal === 'boolean' ? args.primary_for_goal : undefined,
      name: optionalString(args, 'name') ?? undefined,
    })
    await recordGoogleAdsMutationEvent(ctx, {
      customerId: connection.customerId,
      eventType: 'google_ads.conversion_action_updated',
      entityType: 'google_ads_conversion_action',
      entityId: updated.conversionActionId,
      afterState: args as Record<string, unknown>,
      requestId: updated.requestId,
      resourceNames: updated.resourceNames,
    })
    return { conversion_action_id: updated.conversionActionId, resource_names: updated.resourceNames }
  }

  return NOT_HANDLED
}
