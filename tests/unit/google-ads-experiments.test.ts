import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createGoogleAdsCampaignMixExperiment,
  getGoogleAdsCampaignMixExperiment,
  type CampaignMixInput,
} from '../../server/utils/google-ads-experiments.ts'

const connection = { accessToken: 'test-token', developerToken: 'test-dev', customerId: '123-456-7890' }
const customer = 'customers/1234567890'
const resource = customer + '/experiments/10'
const input: CampaignMixInput = {
  name: 'Compare campaign goals', start_date: '2027-01-01', end_date: '2027-02-01',
  arms: [
    { name: 'Clicks', control: true, traffic_split: 50, campaign_ids: ['100'] },
    { name: 'Conversions', control: false, traffic_split: 50, campaign_ids: ['200'] },
  ],
}
const armResources = [customer + '/experimentArms/10~1', customer + '/experimentArms/10~2']
const mutationReceipt = {
  mutateOperationResponses: [
    { experimentResult: { resourceName: resource } },
    ...armResources.map(resourceName => ({ experimentArmResult: { resourceName } })),
  ],
}

test('Campaign Mix creates the experiment and arms atomically and returns provider state', async (t) => {
  const provider = t.mock.method(globalThis, 'fetch', async (url, init) => {
    const path = new URL(String(url)).pathname
    const payload = JSON.parse(String(init?.body))
    const temporary = customer + '/experiments/-1'
    if (path === '/v26/' + customer + '/googleAds:mutate') {
      assert.notEqual(payload.partialFailure, true)
      assert.deepEqual(payload.mutateOperations, [
        { experimentOperation: { create: {
          resourceName: temporary, name: input.name, type: 'COMPARE_CAMPAIGNS', status: 'ENABLED',
          startDate: input.start_date, endDate: input.end_date,
        } } },
        ...input.arms.map(arm => ({ experimentArmOperation: { create: {
          experiment: temporary, name: arm.name, control: arm.control, trafficSplit: String(arm.traffic_split),
          campaigns: arm.campaign_ids.map(id => customer + '/campaigns/' + id),
        } } })),
      ])
      return Response.json(mutationReceipt, { headers: { 'request-id': 'request-1' } })
    }
    assert.equal(path, '/v26/' + customer + '/googleAds:search')
    assert.ok(payload.query.includes(resource))
    if (payload.query.includes('FROM experiment_arm')) {
      return Response.json({ results: input.arms.map((arm, i) => ({ experimentArm: {
        resourceName: armResources[i], name: arm.name, control: arm.control,
        trafficSplit: String(arm.traffic_split), campaigns: arm.campaign_ids.map(id => customer + '/campaigns/' + id),
      } })) })
    }
    assert.match(payload.query, /FROM experiment\b/)
    return Response.json({ results: [{ experiment: {
      resourceName: resource, experimentId: '10', name: input.name, type: 'COMPARE_CAMPAIGNS',
      status: 'ENABLED', startDate: input.start_date, endDate: input.end_date,
    } }] })
  })
  const actual = await createGoogleAdsCampaignMixExperiment(connection, input)
  assert.equal(provider.mock.callCount(), 3)
  assert.deepEqual(actual, {
    customer_id: '1234567890', experiment_id: '10', resource_name: resource, name: input.name,
    type: 'COMPARE_CAMPAIGNS', status: 'ENABLED', start_date: input.start_date, end_date: input.end_date,
    arms: input.arms.map((arm, i) => ({ ...arm, resource_name: armResources[i] })),
    provider_request_id: 'request-1',
  })
})

test('Campaign Mix rejects duplicate campaigns, invalid splits and missing controls before a write', async (t) => {
  const provider = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected fetch') })
  const control = input.arms[0]!
  const treatment = input.arms[1]!
  for (const [arms, expected] of [
    [[control, { ...treatment, campaign_ids: control.campaign_ids }], /same campaigns/i],
    [[control, { ...treatment, traffic_split: 49 }], /100/],
    [[{ ...control, control: false }, treatment], /control/i],
  ] as Array<[CampaignMixInput['arms'], RegExp]>) {
    await assert.rejects(createGoogleAdsCampaignMixExperiment(connection, { ...input, arms }), expected)
  }
  assert.equal(provider.mock.callCount(), 0)
})

test('failed post-create readback returns the experiment ID so callers can retry the read', async (t) => {
  let writes = 0
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).endsWith('googleAds:mutate')) {
      writes++
      return Response.json(mutationReceipt)
    }
    return Response.json({ error: { message: 'unavailable' } }, { status: 503 })
  })
  await assert.rejects(createGoogleAdsCampaignMixExperiment(connection, input),
    /created experiment 10.*get_google_ads_campaign_mix_experiment.*10/i)
  assert.equal(writes, 1)
})

test('reading an absent Campaign Mix experiment reports the missing resource', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.ok(String(url).endsWith('googleAds:search'))
    return Response.json({ results: [] })
  })
  await assert.rejects(getGoogleAdsCampaignMixExperiment(connection, '10'), /experiment 10 was not found/i)
})
