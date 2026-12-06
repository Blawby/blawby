import { HTTPError } from 'nitro'
import { isValidCalendarDate } from '~/shared/calendar-date'
import { cleanCustomerId, mutateGoogleAds, requireNumericId, searchGoogleAdsRows, type GoogleAdsConnection } from './google-ads'

export interface CampaignMixArm {
  name: string
  control: boolean
  traffic_split: number
  campaign_ids: string[]
}

export interface CampaignMixInput {
  name: string
  description?: string
  start_date?: string
  end_date?: string
  arms: CampaignMixArm[]
}

const experimentType = 'COMPARE_CAMPAIGNS'

function invalid(message: string): never {
  throw new HTTPError({ statusCode: 400, message })
}

function validateCampaignMix(input: CampaignMixInput) {
  if (!input.name?.trim() || input.name.length > 1024) invalid('Experiment name must contain 1 to 1024 characters')
  if (input.description !== undefined && (!input.description.trim() || input.description.length > 2048)) invalid('Experiment description must contain 1 to 2048 characters')
  if ((input.start_date !== undefined && !isValidCalendarDate(input.start_date)) || (input.end_date !== undefined && !isValidCalendarDate(input.end_date))) invalid('Experiment dates must be valid YYYY-MM-DD calendar dates')
  if (input.start_date && input.end_date && input.end_date < input.start_date) invalid('Experiment end date cannot precede its start date')
  if (!Array.isArray(input.arms) || input.arms.length < 2 || input.arms.length > 5) invalid('A Campaign Mix experiment requires two to five arms')

  const names = new Set<string>()
  const campaignSets = new Set<string>()
  for (const arm of input.arms) {
    if (!arm?.name?.trim() || arm.name.length > 1024 || names.has(arm.name)) invalid('Experiment arm names must be unique and contain 1 to 1024 characters')
    if (typeof arm.control !== 'boolean' || !Number.isInteger(arm.traffic_split) || arm.traffic_split < 1 || arm.traffic_split > 100) invalid('Each arm requires a control flag and a whole-number traffic split from 1 to 100')
    if (!Array.isArray(arm.campaign_ids) || !arm.campaign_ids.length) invalid('Each arm requires at least one existing campaign ID')
    for (const id of arm.campaign_ids) requireNumericId(id, 'campaign_id')
    const ids = new Set(arm.campaign_ids)
    if (ids.size !== arm.campaign_ids.length) invalid('A campaign ID cannot appear twice within one arm')
    const key = [...ids].sort().join(',')
    if (campaignSets.has(key)) invalid('Two experiment arms cannot contain exactly the same campaigns')
    names.add(arm.name)
    campaignSets.add(key)
  }
  if (input.arms.filter(arm => arm.control).length !== 1) invalid('Exactly one experiment arm must be the control')
  if (input.arms.reduce((sum, arm) => sum + arm.traffic_split, 0) !== 100) invalid('Experiment arm traffic splits must total 100')
}

type ExperimentRow = { experiment: {
  resourceName: string; experimentId: string; name: string; type: string; status: string; startDate?: string; endDate?: string
} }
type ArmRow = { experimentArm: {
  resourceName: string; name: string; control?: boolean; trafficSplit: string | number; campaigns: string[]
} }

export async function getGoogleAdsCampaignMixExperiment(connection: GoogleAdsConnection, experimentId: string) {
  const cid = cleanCustomerId(connection.customerId)
  const resource = `customers/${cid}/experiments/${requireNumericId(experimentId, 'experiment_id')}`
  const [experiments, armRows] = await Promise.all([
    searchGoogleAdsRows<ExperimentRow>(connection, `
      SELECT experiment.resource_name, experiment.experiment_id, experiment.name, experiment.type,
             experiment.status, experiment.start_date, experiment.end_date
      FROM experiment WHERE experiment.resource_name = '${resource}'`, 'Google Ads experiment read failed', 'v26'),
    searchGoogleAdsRows<ArmRow>(connection, `
      SELECT experiment_arm.resource_name, experiment_arm.name, experiment_arm.control,
             experiment_arm.traffic_split, experiment_arm.campaigns
      FROM experiment_arm WHERE experiment_arm.experiment = '${resource}'`, 'Google Ads experiment arms read failed', 'v26'),
  ])
  const experiment = experiments[0]?.experiment
  if (!experiment) throw new HTTPError({ statusCode: 404, message: `Google Ads experiment ${experimentId} was not found` })
  if (experiment.type !== experimentType) invalid(`Google Ads experiment ${experimentId} is not a Campaign Mix experiment`)
  if (experiment.resourceName !== resource || String(experiment.experimentId) !== experimentId || !experiment.name || !experiment.status || armRows.length < 2) {
    throw new Error(`Google Ads returned incomplete data for Campaign Mix experiment ${experimentId}`)
  }

  const campaignPrefix = `customers/${cid}/campaigns/`
  const arms = armRows.map(({ experimentArm: arm }) => {
    const split = Number(arm?.trafficSplit)
    if (!arm?.resourceName || !arm.name || !Number.isInteger(split) || split < 1 || !arm.campaigns?.length) {
      throw new Error(`Google Ads returned an incomplete arm for experiment ${experimentId}`)
    }
    const ids = arm.campaigns.map(campaign => {
      const id = campaign.slice(campaignPrefix.length)
      if (!campaign.startsWith(campaignPrefix) || !/^\d+$/u.test(id)) throw new Error(`Invalid campaign resource in experiment arm ${arm.resourceName}`)
      return id
    })
    return { resource_name: arm.resourceName, name: arm.name, control: arm.control === true, traffic_split: split, campaign_ids: ids }
  })

  return {
    customer_id: cid, experiment_id: experimentId, resource_name: experiment.resourceName, name: experiment.name,
    type: experiment.type, status: experiment.status, start_date: experiment.startDate || null, end_date: experiment.endDate || null, arms,
  }
}

export async function createGoogleAdsCampaignMixExperiment(connection: GoogleAdsConnection, input: CampaignMixInput) {
  validateCampaignMix(input)
  const cid = cleanCustomerId(connection.customerId)
  const temporaryExperiment = `customers/${cid}/experiments/-1`
  const experiment = {
    resourceName: temporaryExperiment, name: input.name, type: experimentType, status: 'ENABLED',
    description: input.description, startDate: input.start_date, endDate: input.end_date,
  }
  const operations = [
    { experimentOperation: { create: experiment } },
    ...input.arms.map(arm => ({ experimentArmOperation: { create: {
      experiment: temporaryExperiment, name: arm.name, control: arm.control, trafficSplit: String(arm.traffic_split),
      campaigns: arm.campaign_ids.map(id => `customers/${cid}/campaigns/${id}`),
    } } })),
  ]
  const receipt = await mutateGoogleAds(connection, operations, 'Google Ads Campaign Mix creation (allowlisted accounts only)', 'v26')
  const resource = receipt.responses[0]?.experimentResult?.resourceName
  const id = resource?.split('/').pop()
  if (!id || !/^\d+$/u.test(id) || resource !== `customers/${cid}/experiments/${id}`) {
    throw new Error('Google Ads did not return an experiment ID. Inspect the experiment by name before retrying creation.')
  }
  try {
    const actual = await getGoogleAdsCampaignMixExperiment(connection, id)
    const receiptArms = new Set(receipt.responses.slice(1).map(r => r.experimentArmResult?.resourceName))
    if (actual.arms.length !== input.arms.length || receiptArms.size !== input.arms.length || actual.arms.some(arm => !receiptArms.delete(arm.resource_name))) {
      throw new Error('The experiment arms in the mutation receipt do not match the available readback')
    }
    return { ...actual, provider_request_id: receipt.requestId }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`Google Ads created experiment ${id}. Readback failed: ${detail}. Retry get_google_ads_campaign_mix_experiment with experiment_id ${id}.`, { cause: error })
  }
}
