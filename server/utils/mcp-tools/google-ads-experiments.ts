import { calendarDateSchema } from '~/utils/timezone'
import {
  createGoogleAdsCampaignMixExperiment, getGoogleAdsCampaignMixExperiment, type CampaignMixArm,
} from '~/server/utils/google-ads-experiments'
import type { GoogleAdsConnection } from '~/server/utils/google-ads'
import { organizationTool } from './shared'
import { NOT_HANDLED, optionalString, requiredString, type McpExecutorContext } from './execution'

const string = { type: 'string' }
const numericId = { type: 'string', pattern: '^\\d+$' }
const nullableString = { type: ['string', 'null'] }
const armFields = {
  name: { type: 'string', minLength: 1, maxLength: 1024 },
  control: { type: 'boolean', description: 'True for exactly one arm.' },
  traffic_split: { type: 'integer', minimum: 1, maximum: 100, description: 'Percent of traffic. All arms must total 100.' },
  campaign_ids: { type: 'array', items: numericId, minItems: 1, uniqueItems: true, description: 'Existing Google Ads campaign IDs in this customer.' },
}
const object = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false })
const resultFields = {
  customer_id: string, experiment_id: string, resource_name: string, name: string,
  type: string, status: string, start_date: nullableString, end_date: nullableString,
  arms: { type: 'array', items: object({ resource_name: string, ...armFields }) },
}

export const GOOGLE_ADS_EXPERIMENT_TOOLS = [
  organizationTool({
    name: 'create_google_ads_campaign_mix_experiment', domain: 'google_ads',
    minimumRole: 'admin', requiredEntitlement: 'google_ads_management',
    description: 'Start an enabled Google Ads Campaign Mix experiment across existing campaigns, assigning traffic to two to five named arms. Google restricts this feature to allowlisted accounts. Returns the experiment and arms read back from Google.',
    inputSchema: {
      name: { type: 'string', minLength: 1, maxLength: 1024, description: 'Experiment name, unique within the connected customer.' },
      description: { type: 'string', minLength: 1, maxLength: 2048 },
      arms: { type: 'array', minItems: 2, maxItems: 5, items: object(armFields) },
      start_date: { ...calendarDateSchema, description: 'Optional experiment start date in the Google Ads account time zone.' },
      end_date: { ...calendarDateSchema, description: 'Optional inclusive end date in the Google Ads account time zone.' },
    },
    required: ['name', 'arms'],
    outputSchema: object({ ...resultFields, provider_request_id: nullableString }),
  }),
  organizationTool({
    name: 'get_google_ads_campaign_mix_experiment', domain: 'google_ads', minimumRole: 'admin',
    description: 'Read the current Google Ads Campaign Mix experiment status, dates, control and treatment arms, assigned campaign IDs and traffic splits.',
    inputSchema: { experiment_id: { ...numericId, description: 'Numeric experiment ID in the connected Google Ads account.' } },
    required: ['experiment_id'], outputSchema: object(resultFields),
  }),
]

export async function handleGoogleAdsExperimentTools(
  ctx: McpExecutorContext,
  connection: GoogleAdsConnection,
  recordCreated: (created: Awaited<ReturnType<typeof createGoogleAdsCampaignMixExperiment>>) => Promise<void>,
) {
  const { args, toolName } = ctx
  if (toolName === 'get_google_ads_campaign_mix_experiment') {
    return getGoogleAdsCampaignMixExperiment(connection, requiredString(args, 'experiment_id'))
  }
  if (toolName !== 'create_google_ads_campaign_mix_experiment') return NOT_HANDLED
  const created = await createGoogleAdsCampaignMixExperiment(connection, {
    name: requiredString(args, 'name'), arms: args.arms as CampaignMixArm[],
    description: optionalString(args, 'description') ?? undefined,
    start_date: optionalString(args, 'start_date') ?? undefined, end_date: optionalString(args, 'end_date') ?? undefined,
  })
  try {
    await recordCreated(created)
  } catch (error) {
    throw new Error(`Google Ads created experiment ${created.experiment_id}, but Blawby could not record the audit event. Read the existing experiment by ID.`, { cause: error })
  }
  return created
}
