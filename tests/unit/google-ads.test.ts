import assert from 'node:assert/strict'
import test from 'node:test'
import {
  addGoogleAdsKeywords,
  createGoogleAdsAdGroup,
  createGoogleAdsResponsiveSearchAd,
  formatGoogleAdsCustomerId,
  listGoogleAdsAccounts,
  listGoogleAdsAds,
  listGoogleAdsKeywords,
  listGoogleAdsSitelinks,
  getGoogleAdsCampaignDetail,
  createGoogleAdsSearchCampaign,
  updateGoogleAdsAdGroup,
  updateGoogleAdsCampaign,
  duplicateGoogleAdsSearchCampaign,
  assignGoogleAdsBudget,
  updateGoogleAdsConversionAction,
  updateGoogleAdsKeywords,
  updateGoogleAdsResponsiveSearchAd,
  upsertGoogleAdsCampaignSitelinks,
  getGoogleAdsPerformanceSummary,
  type CreateSearchCampaignInput,
} from '../../server/utils/google-ads.ts'

test('listGoogleAdsAccounts queries accessible customers and retrieves descriptive names', async (t) => {
  const requests: Array<{ url: string; method?: string; body?: string }> = []
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = String(input)
    requests.push({ url, method: init?.method, body: init?.body ? String(init.body) : undefined })
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer test-token')
    assert.equal(new Headers(init?.headers).get('developer-token'), 'dev-tok-123')

    if (url.endsWith('/customers:listAccessibleCustomers')) {
      return Response.json({
        resourceNames: ['customers/3317427925', 'customers/1234567890', 'customers/5555555555', 'customers/8699514202'],
      })
    }

    if (url.includes('/customers/3317427925/googleAds:search')) {
      return Response.json({
        results: [
          {
            customer: {
              id: '3317427925',
              descriptiveName: 'Blawby',
              currencyCode: 'USD',
              timeZone: 'America/New_York',
              manager: false,
            },
          },
        ],
      })
    }

    if (url.includes('/customers/5555555555/googleAds:search')) {
      return Response.json({ error: { code: 403, message: 'The caller does not have permission', details: [{ errors: [{ errorCode: { authorizationError: 'DEVELOPER_TOKEN_NOT_APPROVED' }, message: 'The developer token is only approved for use with test accounts.' }] }] } }, { status: 403 })
    }

    if (url.includes('/customers/8699514202/googleAds:search')) {
      return Response.json({ error: { code: 403, message: 'The caller does not have permission', details: [{ errors: [{ errorCode: { authorizationError: 'CUSTOMER_NOT_ENABLED' }, message: "The customer account can't be accessed because it is not yet enabled or has been deactivated." }] }] } }, { status: 403 })
    }

    if (url.includes('/customers/1234567890/googleAds:search')) {
      return Response.json({
        results: [
          {
            customer: {
              id: '1234567890',
              descriptiveName: 'Client Account',
              currencyCode: 'THB',
              timeZone: 'Asia/Bangkok',
              manager: true,
            },
          },
        ],
      })
    }

    return new Response('Not found', { status: 404 })
  })

  const accounts = await listGoogleAdsAccounts('test-token', 'dev-tok-123')
  assert.equal(accounts.length, 4)
  // An account Google will not describe carries Google's reason, not a made-up name.
  assert.deepEqual(accounts[2], { customerId: '5555555555', formatted_customer_id: '555-555-5555', descriptiveName: null, error: 'DEVELOPER_TOKEN_NOT_APPROVED: The developer token is only approved for use with test accounts.' })
  // A cancelled or never-enabled account is marked, not reported as a failure.
  assert.deepEqual(accounts[3], { customerId: '8699514202', formatted_customer_id: '869-951-4202', descriptiveName: null, not_enabled: true })
  assert.deepEqual(accounts[0], {
    customerId: '3317427925',
    formatted_customer_id: '331-742-7925',
    descriptiveName: 'Blawby',
    currencyCode: 'USD',
    timeZone: 'America/New_York',
    is_manager: false,
  })
  assert.deepEqual(accounts[1], {
    customerId: '1234567890',
    formatted_customer_id: '123-456-7890',
    descriptiveName: 'Client Account',
    currencyCode: 'THB',
    timeZone: 'Asia/Bangkok',
    is_manager: true,
  })
  assert.equal(requests.length, 5)
  assert.equal(formatGoogleAdsCustomerId('331-742-7925'), '331-742-7925')
  assert.equal(formatGoogleAdsCustomerId('12345'), '12345')
})

test('creating a search campaign submits its budget, targeting and copy atomically while paused and returns Google resource names', async (t) => {
  const targetUrl = 'https://blawby.com/blog/operations/preview'
  const headlines = ['Discover Krabi', 'Authentic Tours', 'Book Online Now']
  const descriptions = ['Explore breathtaking islands with local experts.', 'Personalized tours with guaranteed quality.']
  const providerFetch = t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(String(input))
    assert.equal(url.origin, 'https://googleads.googleapis.com')
    assert.match(url.pathname, /^\/v\d+\/customers\/3317427925\/googleAds:mutate$/)
    assert.equal(init?.method, 'POST')
    const headers = new Headers(init?.headers)
    assert.equal(headers.get('Authorization'), 'Bearer test-token')
    assert.equal(headers.get('developer-token'), 'dev-tok')
    assert.equal(headers.get('Content-Type'), 'application/json')

    const { mutateOperations: operations, partialFailure } = JSON.parse(String(init?.body))
    assert.notEqual(partialFailure, true)
    assert.equal(operations.length, 6)
    const budget = operations[0].campaignBudgetOperation.create
    const campaign = operations[1].campaignOperation.create
    const adGroup = operations[2].adGroupOperation.create
    assert.match(budget.resourceName, /^customers\/3317427925\/campaignBudgets\/-\d+$/)
    assert.match(campaign.resourceName, /^customers\/3317427925\/campaigns\/-\d+$/)
    assert.match(adGroup.resourceName, /^customers\/3317427925\/adGroups\/-\d+$/)
    assert.equal(budget.amountMicros, '15000000')
    assert.equal(budget.explicitlyShared, false)
    assert.equal(campaign.name, 'New Blog Post Campaign')
    assert.equal(campaign.status, 'PAUSED')
    assert.equal(campaign.advertisingChannelType, 'SEARCH')
    assert.deepEqual(campaign.targetSpend, {})
    assert.equal(campaign.containsEuPoliticalAdvertising, 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING')
    assert.deepEqual(campaign.networkSettings, { targetGoogleSearch: true, targetSearchNetwork: false, targetContentNetwork: false, targetPartnerSearchNetwork: false })
    assert.equal(campaign.campaignBudget, budget.resourceName)
    assert.equal(adGroup.campaign, campaign.resourceName)
    assert.deepEqual(operations.slice(3, 5).map((operation: {
      adGroupCriterionOperation: { create: { adGroup: string; keyword: { text: string; matchType: string } } }
    }) => ({
      adGroup: operation.adGroupCriterionOperation.create.adGroup,
      keyword: operation.adGroupCriterionOperation.create.keyword,
    })), [
      { adGroup: adGroup.resourceName, keyword: { text: 'krabi tours', matchType: 'PHRASE' } },
      { adGroup: adGroup.resourceName, keyword: { text: 'local island guide', matchType: 'EXACT' } },
    ])
    const ad = operations[5].adGroupAdOperation.create
    assert.equal(ad.adGroup, adGroup.resourceName)
    assert.deepEqual(ad.ad.finalUrls, [targetUrl])
    assert.deepEqual(ad.ad.responsiveSearchAd, {
      headlines: headlines.map(text => ({ text })),
      descriptions: descriptions.map(text => ({ text })),
    })

    return Response.json({
      mutateOperationResponses: [
        { campaignBudgetResult: { resourceName: 'customers/3317427925/campaignBudgets/888' } },
        { campaignResult: { resourceName: 'customers/3317427925/campaigns/222' } },
        { adGroupResult: { resourceName: 'customers/3317427925/adGroups/333' } },
        { adGroupCriterionResult: { resourceName: 'customers/3317427925/adGroupCriteria/444' } },
        { adGroupCriterionResult: { resourceName: 'customers/3317427925/adGroupCriteria/445' } },
        { adGroupAdResult: { resourceName: 'customers/3317427925/adGroupAds/555' } },
      ],
    })
  })

  const result = await createGoogleAdsSearchCampaign('test-token', 'dev-tok', '331-742-7925', {
    name: 'New Blog Post Campaign',
    dailyBudgetAmountMicros: 15000000,
    targetUrl,
    keywords: [{ text: 'krabi tours', matchType: 'PHRASE' }, { text: 'local island guide', matchType: 'EXACT' }],
    headlines,
    descriptions,
    containsEuPoliticalAdvertising: false,
  })

  assert.equal(providerFetch.mock.callCount(), 1)
  assert.deepEqual(result, {
    campaignId: '222',
    resourceName: 'customers/3317427925/campaigns/222',
    budgetResourceName: 'customers/3317427925/campaignBudgets/888',
    adGroupResourceName: 'customers/3317427925/adGroups/333',
    adResourceName: 'customers/3317427925/adGroupAds/555',
    status: 'PAUSED',
    requestId: null,
  })
})

for (const [scenario, declaration, expectedValue] of [
  ['omits an unanswered declaration', {}, undefined],
  ['preserves an explicit positive declaration', { containsEuPoliticalAdvertising: true }, 'CONTAINS_EU_POLITICAL_ADVERTISING'],
] as const) {
  test(`creating an enabled, location-targeted campaign ${scenario}`, async (t) => {
    const customer = 'customers/3317427925'
    const providerFetch = t.mock.method(globalThis, 'fetch', async (input, init) => {
      assert.equal(String(input), `https://googleads.googleapis.com/v26/${customer}/googleAds:mutate`)
      const { mutateOperations, partialFailure } = JSON.parse(String(init?.body))
      assert.notEqual(partialFailure, true)
      const campaign = mutateOperations[1].campaignOperation.create
      assert.equal(campaign.status, 'ENABLED')
      assert.equal(Object.hasOwn(campaign, 'containsEuPoliticalAdvertising'), expectedValue !== undefined)
      assert.equal(campaign.containsEuPoliticalAdvertising, expectedValue)
      assert.deepEqual(mutateOperations[3].campaignCriterionOperation.create, {
        campaign: campaign.resourceName,
        location: { geoTargetConstant: 'geoTargetConstants/21160' },
      })
      assert.ok(mutateOperations[4].adGroupAdOperation.create)
      return Response.json({ mutateOperationResponses: [
        { campaignBudgetResult: { resourceName: `${customer}/campaignBudgets/1` } },
        { campaignResult: { resourceName: `${customer}/campaigns/2` } },
        { adGroupResult: { resourceName: `${customer}/adGroups/3` } },
        { campaignCriterionResult: { resourceName: `${customer}/campaignCriteria/2~21160` } },
        { adGroupAdResult: { resourceName: `${customer}/adGroupAds/3~4` } },
      ] })
    })

    const result = await createGoogleAdsSearchCampaign('token', 'developer', '3317427925', {
      name: 'North Carolina search', dailyBudgetAmountMicros: 1000000, status: 'ENABLED',
      locationIds: ['21160'], targetUrl: 'https://example.com/guide', keywords: [],
      headlines: ['Read the guide', 'North Carolina guide', 'View the steps'],
      descriptions: ['Read the complete guide.', 'See the steps for North Carolina.'],
      ...declaration,
    })
    assert.equal(providerFetch.mock.callCount(), 1)
    assert.equal(result.status, 'ENABLED')
    assert.equal(result.adResourceName, `${customer}/adGroupAds/3~4`)
  })
}

test('each Search campaign bidding strategy serializes exactly one Google bidding field', async (t) => {
  const campaignInput: CreateSearchCampaignInput = {
    name: 'Guides', dailyBudgetAmountMicros: 1_000_000, targetUrl: 'https://example.com/guides',
    keywords: [], headlines: ['Guide One', 'Guide Two', 'Guide Three'],
    descriptions: ['Explore the guides.', 'Read the guide.'],
  }
  const strategies = [
    [{ type: 'MAXIMIZE_CLICKS' }, { targetSpend: {} }],
    [{ type: 'MAXIMIZE_CONVERSIONS' }, { maximizeConversions: {} }],
    [{
      type: 'TARGET_IMPRESSION_SHARE', location: 'TOP_OF_PAGE',
      location_fraction_micros: 750_000, cpc_bid_ceiling_micros: 4_000_000,
    }, { targetImpressionShare: { location: 'TOP_OF_PAGE', locationFractionMicros: '750000', cpcBidCeilingMicros: '4000000' } }],
  ] as const
  const submitted: Array<Record<string, unknown>> = []
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { mutateOperations } = JSON.parse(String(init?.body))
    const campaign = mutateOperations[1].campaignOperation.create
    submitted.push(Object.fromEntries(Object.entries(campaign).filter(([key]) =>
      ['targetSpend', 'maximizeConversions', 'targetImpressionShare'].includes(key))))
    const prefix = 'customers/123'
    return Response.json({ mutateOperationResponses: [
      { campaignBudgetResult: { resourceName: prefix + '/campaignBudgets/1' } },
      { campaignResult: { resourceName: prefix + '/campaigns/2' } },
      { adGroupResult: { resourceName: prefix + '/adGroups/3' } },
      { adGroupAdResult: { resourceName: prefix + '/adGroupAds/3~4' } },
    ] })
  })
  for (const [bidding] of strategies) {
    await createGoogleAdsSearchCampaign('token', 'dev', '123', { ...campaignInput, bidding })
  }
  assert.deepEqual(submitted, strategies.map(([, expected]) => expected))
})

test('invalid bidding fields are rejected before any Google Ads write', async (t) => {
  const provider = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected fetch') })
  const share = {
    type: 'TARGET_IMPRESSION_SHARE', location: 'ANYWHERE_ON_PAGE',
    location_fraction_micros: 1_000_000, cpc_bid_ceiling_micros: 1,
  }
  for (const invalid of [
    null, { type: 'UNKNOWN' }, { type: 'MAXIMIZE_CONVERSIONS', target_cpa_micros: 1 },
    { ...share, location: 'UNKNOWN' }, { ...share, location_fraction_micros: 1_000_001 },
    { ...share, cpc_bid_ceiling_micros: 0 }, { type: 'TARGET_IMPRESSION_SHARE' },
  ]) {
    await assert.rejects(createGoogleAdsSearchCampaign('token', 'dev', '123', {
      name: 'Guides', dailyBudgetAmountMicros: 1_000_000, targetUrl: 'https://example.com/guides',
      keywords: [], headlines: ['Guide One', 'Guide Two', 'Guide Three'],
      descriptions: ['Explore the guides.', 'Read the guide.'],
      bidding: invalid as CreateSearchCampaignInput['bidding'],
    }), /bidding|strategy|impression share|location_fraction_micros|cpc_bid_ceiling_micros|only accepts/i)
  }
  assert.equal(provider.mock.callCount(), 0)
})

test('creating a search campaign reports Google’s missing-declaration error when no declaration is supplied', async (t) => {
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(String(input))
    assert.equal(url.origin, 'https://googleads.googleapis.com')
    assert.match(url.pathname, /^\/v\d+\/customers\/3317427925\/googleAds:mutate$/)
    assert.equal(init?.method, 'POST')
    const { mutateOperations } = JSON.parse(String(init?.body))
    assert.equal(Object.hasOwn(mutateOperations[1].campaignOperation.create, 'containsEuPoliticalAdvertising'), false)
    return Response.json({ error: { code: 400, message: 'Request contains an invalid argument.', details: [{ errors: [{ errorCode: { fieldError: 'REQUIRED' }, message: 'The required field was not present.', location: { fieldPathElements: [{ fieldName: 'mutate_operations', index: 1 }, { fieldName: 'campaign_operation' }, { fieldName: 'create' }, { fieldName: 'contains_eu_political_advertising' }] } }] }] } }, { status: 400 })
  })

  await assert.rejects(createGoogleAdsSearchCampaign('test-token', 'dev-tok', '331-742-7925', {
    name: 'New Blog Post Campaign',
    dailyBudgetAmountMicros: 15000000,
    targetUrl: 'https://blawby.com/blog/operations/preview',
    keywords: [{ text: 'krabi tours', matchType: 'PHRASE' }],
    headlines: ['Discover Krabi', 'Authentic Tours', 'Book Online Now'],
    descriptions: ['Explore breathtaking islands with local experts.', 'Personalized tours with guaranteed quality.'],
  }), { message: 'Google Ads campaign creation failed: REQUIRED: The required field was not present. (mutate_operations[1].campaign_operation.create.contains_eu_political_advertising)' })
})

test('campaign detail reports provider read failures instead of returning empty targeting or ad copy', async (t) => {
  for (const failedQuery of ['FROM ad_group WHERE', 'FROM ad_group_criterion WHERE', 'FROM ad_group_ad WHERE']) {
    const providerFetch = t.mock.method(globalThis, 'fetch', async (_input, init) => {
      const { query } = JSON.parse(String(init?.body))
      if (query.includes(failedQuery)) return new Response('Access denied', { status: 403 })
      if (query.includes('FROM campaign WHERE')) return Response.json({ results: [{ campaign: { id: '100', name: 'Source', status: 'PAUSED', advertisingChannelType: 'SEARCH' } }] })
      return Response.json({ results: [] })
    })
    await assert.rejects(getGoogleAdsCampaignDetail('token', 'dev', '3317427925', '100'), /query failed \(403\): Access denied/u)
    providerFetch.mock.restore()
  }
})

test('campaign creation refuses invalid copy before sending a provider mutation', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('Invalid copy must not reach the provider') })
  await assert.rejects(createGoogleAdsSearchCampaign('token', 'dev', '3317427925', {
    name: 'Campaign', dailyBudgetAmountMicros: 1000000, targetUrl: 'https://example.com', keywords: [],
    headlines: ['A'.repeat(31), 'Second headline', 'Third headline'],
    descriptions: ['First description', 'Second description'], containsEuPoliticalAdvertising: false,
  }), /3 to 15 unique nonempty headlines of at most 30 characters/u)
})

test('campaign updates reject incomplete input and another campaign’s budget before any write', async (t) => {
  t.mock.method(globalThis, 'fetch', async (input) => {
    assert.ok(String(input).endsWith('/googleAds:search'), 'invalid input must not trigger a mutation')
    return Response.json({ results: [{ campaignBudget: { id: '999' } }] })
  })
  await assert.rejects(updateGoogleAdsCampaign('token', 'dev', '3317427925', { campaignId: '222', status: 'ENABLED', dailyBudgetAmountMicros: 20000000 }), /must be supplied together/u)
  await assert.rejects(updateGoogleAdsCampaign('token', 'dev', '3317427925', { campaignId: '222' }), /Supply a status, daily budget or bidding strategy/u)
  await assert.rejects(updateGoogleAdsCampaign('token', 'dev', '3317427925', { campaignId: '222', status: 'ENABLED', budgetId: '888', dailyBudgetAmountMicros: 20000000 }), /does not belong to campaign 222/u)
})

test('getGoogleAdsPerformanceSummary reads the customer by day and totals it with blended CPC', async (t) => {
  let query = ''
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    query = (JSON.parse(String(init.body)) as { query: string }).query
    return Response.json({
      results: [
        { customer: { currencyCode: 'USD' }, segments: { date: '2026-09-01' }, metrics: { clicks: '60', impressions: '1200', costMicros: '30000000', conversions: 6 } },
        { customer: { currencyCode: 'USD' }, segments: { date: '2026-09-03' }, metrics: { clicks: '40', impressions: '800', costMicros: '20000000', conversions: 4 } },
      ],
    })
  })

  const summary = await getGoogleAdsPerformanceSummary('test-token', 'dev-tok', '331-742-7925', '2026-09-01', '2026-09-30')
  assert.match(query, /segments\.date, metrics\.clicks/)
  assert.equal(summary.currencyCode, 'USD')
  assert.equal(summary.clicks, 100)
  assert.equal(summary.impressions, 2000)
  assert.equal(summary.costMicros, 50000000)
  assert.equal(summary.conversions, 10)
  assert.equal(summary.averageCpcMicros, 500000) // 50M / 100
  assert.deepEqual(summary.days, [
    { date: '2026-09-01', clicks: 60, impressions: 1200, costMicros: 30000000, conversions: 6 },
    { date: '2026-09-03', clicks: 40, impressions: 800, costMicros: 20000000, conversions: 4 },
  ])
})

const testConn = { accessToken: 'test-token', developerToken: 'dev-tok', customerId: '123-456-7890' }

test('listGoogleAdsAds, listGoogleAdsKeywords and listGoogleAdsSitelinks map GAQL resources', async (t) => {
  t.mock.method(globalThis, 'fetch', async (_input, init) => {
    const { query } = JSON.parse(String(init?.body))
    if (query.includes('FROM ad_group_ad')) {
      return Response.json({ results: [{
        campaign: { id: '11', name: 'IEP Campaign' },
        adGroup: { id: '22', name: 'IEP vs 504' },
        adGroupAd: {
          resourceName: 'customers/1234567890/adGroupAds/22~33', status: 'ENABLED', adStrength: 'EXCELLENT',
          policySummary: { approvalStatus: 'APPROVED', reviewStatus: 'REVIEWED', policyTopicEntries: [] },
          ad: { id: '33', finalUrls: ['https://www.northcarolinalegalservices.org/blog/iep-vs-504'], responsiveSearchAd: {
            headlines: [{ text: 'IEP vs 504 Plan' }], descriptions: [{ text: 'Compare IEP and 504 protections.' }], path1: 'IEP', path2: '504-Plan',
          } },
        },
        metrics: { impressions: '50', clicks: '4', costMicros: '8000000', conversions: 1 },
      }] })
    }
    if (query.includes('FROM ad_group_criterion')) {
      assert.equal(query.includes('metrics.'), false, 'ad_group_criterion GAQL rejects metrics fields')
      return Response.json({ results: [{
        campaign: { id: '11', name: 'IEP Campaign' }, adGroup: { id: '22', name: 'IEP vs 504' },
        adGroupCriterion: { criterionId: '44', resourceName: 'customers/1234567890/adGroupCriteria/22~44', status: 'ENABLED', negative: false, keyword: { text: 'iep vs 504', matchType: 'EXACT' } },
      }] })
    }
    if (query.includes('FROM keyword_view')) {
      return Response.json({ results: [{
        adGroupCriterion: { criterionId: '44' },
        metrics: { impressions: '50', clicks: '4', costMicros: '8000000', conversions: 1 },
      }] })
    }
    if (query.includes('FROM campaign_criterion')) {
      return Response.json({ results: [{
        campaign: { id: '11', name: 'IEP Campaign' },
        campaignCriterion: { criterionId: '55', resourceName: 'customers/1234567890/campaignCriteria/11~55', status: 'ENABLED', negative: true, keyword: { text: 'free lawyer', matchType: 'PHRASE' } },
      }] })
    }
    if (query.includes('FROM asset')) {
      return Response.json({ results: [{
        asset: { id: '66', resourceName: 'customers/1234567890/assets/66', finalUrls: ['https://www.northcarolinalegalservices.org/schedule'], sitelinkAsset: { linkText: 'Schedule Consultation', description1: 'Speak with an attorney', description2: 'Confidential review' } },
      }] })
    }
    return Response.json({ results: [{
      campaign: { id: '11', name: 'IEP Campaign' }, asset: { id: '66' },
      campaignAsset: { resourceName: 'customers/1234567890/campaignAssets/11~66~SITELINK', status: 'ENABLED' },
    }] })
  })

  const ads = await listGoogleAdsAds(testConn, { campaignId: '11' })
  assert.equal(ads[0]?.adId, '33')
  assert.equal(ads[0]?.adStrength, 'EXCELLENT')
  assert.equal(ads[0]?.path2, '504-Plan')

  const keywords = await listGoogleAdsKeywords(testConn, { campaignId: '11' })
  assert.equal(keywords.length, 2)
  assert.equal(keywords[1]?.scope, 'campaign')
  assert.equal(keywords[1]?.negative, true)

  const sitelinks = await listGoogleAdsSitelinks(testConn, { campaignId: '11' })
  assert.equal(sitelinks[0]?.linkText, 'Schedule Consultation')
  assert.equal(sitelinks[0]?.campaignLinks[0]?.campaignId, '11')
})

test('Google Ads ad-group, keyword, RSA, sitelink and conversion mutations build valid v25 operations', async (t) => {
  const sentBodies: Array<{ mutateOperations: Array<Record<string, unknown>> }> = []
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    assert.match(String(input), /\/customers\/1234567890\/googleAds:mutate$/)
    const body = JSON.parse(String(init?.body)) as { mutateOperations: Array<Record<string, unknown>> }
    sentBodies.push(body)
    return Response.json({
      mutateOperationResponses: body.mutateOperations.map((op, i) => {
        if (op.adGroupOperation) return { adGroupResult: { resourceName: 'customers/1234567890/adGroups/901' } }
        if (op.adGroupCriterionOperation) return { adGroupCriterionResult: { resourceName: `customers/1234567890/adGroupCriteria/901~${i}` } }
        if (op.campaignCriterionOperation) return { campaignCriterionResult: { resourceName: `customers/1234567890/campaignCriteria/11~${i}` } }
        if (op.adGroupAdOperation) return { adGroupAdResult: { resourceName: 'customers/1234567890/adGroupAds/901~701' } }
        if (op.adOperation) return { adResult: { resourceName: 'customers/1234567890/ads/701' } }
        if (op.assetOperation) return { assetResult: { resourceName: 'customers/1234567890/assets/801' } }
        if (op.campaignAssetOperation) return { campaignAssetResult: { resourceName: 'customers/1234567890/campaignAssets/11~801~SITELINK' } }
        return { conversionActionResult: { resourceName: 'customers/1234567890/conversionActions/501' } }
      }),
    })
  })

  const ag = await createGoogleAdsAdGroup(testConn, { campaignId: '11', name: 'Informal Removals', keywords: [{ text: 'shortened school day', matchType: 'PHRASE' }] })
  assert.equal(ag.adGroupId, '901')
  assert.equal(ag.keywordResourceNames.length, 1)

  await updateGoogleAdsAdGroup(testConn, { adGroupId: '901', status: 'PAUSED' })
  await addGoogleAdsKeywords(testConn, { campaignId: '11', keywords: [{ text: 'criminal law', matchType: 'PHRASE', negative: true }] })
  await updateGoogleAdsKeywords(testConn, { operations: [{ scope: 'ad_group', parentId: '901', criterionId: '1', action: 'update', status: 'PAUSED' }] })

  const rsa = await createGoogleAdsResponsiveSearchAd(testConn, {
    adGroupId: '901', finalUrl: 'https://www.northcarolinalegalservices.org/blog/test',
    path1: 'Education', path2: 'Removals',
    headlines: ['Shortened School Day Help', 'Informal School Removals', 'NC Education Lawyers'],
    descriptions: ['Protect your child from illegal shortened school days.', 'Speak with an education attorney today.'],
  })
  assert.equal(rsa.adId, '701')

  await updateGoogleAdsResponsiveSearchAd(testConn, { adGroupId: '901', adId: '701', finalUrl: 'https://www.northcarolinalegalservices.org/blog/fixed' })
  await upsertGoogleAdsCampaignSitelinks(testConn, {
    campaignId: '11',
    createAndAttach: [{ linkText: 'Book Consultation', description1: 'Talk with our team', finalUrl: 'https://www.northcarolinalegalservices.org/schedule' }],
  })
  await updateGoogleAdsConversionAction(testConn, { conversionActionId: '501', primaryForGoal: true, name: 'Consultation CTA' })

  assert.equal(sentBodies.length, 8)
  await assert.rejects(addGoogleAdsKeywords(testConn, { campaignId: '11', keywords: [{ text: 'positive', negative: false }] }), /must set negative: true/)
  await assert.rejects(upsertGoogleAdsCampaignSitelinks(testConn, { campaignId: '11', detachResourceNames: ['customers/1234567890/campaignAssets/99~1~SITELINK'] }), /must belong to campaign 11/)
})


/** Google's JSON as the tests read it: any path into an object or array. */
type Json = { [key: string]: Json } & Json[]
type Mutation = { mutateOperations: Json[]; validateOnly?: boolean }

/** A Google Ads account that answers GAQL by resource and records every mutate. */
function fakeGoogleAds(t: { mock: { method: typeof import('node:test').mock.method } }, rows: Record<string, unknown[]>, mutate: (body: Mutation) => Response) {
  const mutations: Mutation[] = []
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    if (String(input).endsWith('/googleAds:mutate')) {
      mutations.push(body)
      return mutate(body)
    }
    const resource = /FROM (\w+)/u.exec(body.query)![1]!
    const results = rows[resource] ?? []
    // The first page of a two-row result carries a page token, as Google pages large results.
    if (results.length > 1 && !body.pageToken) return Response.json({ results: results.slice(0, 1), nextPageToken: 'page-2' })
    return Response.json({ results: body.pageToken ? results.slice(1) : results })
  })
  return mutations
}

const C = 'customers/1234567890'
const adsConn = { accessToken: 'test-token', developerToken: 'dev-tok', customerId: '1234567890' }
const sourceRows = {
  campaign: [{
    campaign: {
      resourceName: `${C}/campaigns/100`, name: 'Consultations', status: 'ENABLED', advertisingChannelType: 'SEARCH', experimentType: 'BASE',
      biddingStrategyType: 'TARGET_SPEND', biddingStrategy: `${C}/biddingStrategies/77`,
      networkSettings: { targetGoogleSearch: true, targetSearchNetwork: true, targetContentNetwork: false, targetPartnerSearchNetwork: false },
      geoTargetTypeSetting: { positiveGeoTargetType: 'PRESENCE', negativeGeoTargetType: 'PRESENCE' },
      dynamicSearchAdsSetting: { domainName: 'legal-aid.example', languageCode: 'en' }, finalUrlSuffix: 'src=ads',
      containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
    },
    campaignBudget: { resourceName: `${C}/campaignBudgets/55`, amountMicros: '20000000', deliveryMethod: 'STANDARD', explicitlyShared: true },
  }],
  campaign_criterion: [
    { campaignCriterion: { resourceName: `${C}/campaignCriteria/100~2840`, type: 'LOCATION', status: 'ENABLED', negative: false, location: { geoTargetConstant: 'geoTargetConstants/2840' } } },
    { campaignCriterion: { resourceName: `${C}/campaignCriteria/100~1014221`, type: 'LOCATION', status: 'ENABLED', negative: true, location: { geoTargetConstant: 'geoTargetConstants/1014221' } } },
    { campaignCriterion: { resourceName: `${C}/campaignCriteria/100~9`, type: 'KEYWORD', status: 'ENABLED', negative: true, keyword: { text: 'free', matchType: 'BROAD' } } },
    { campaignCriterion: { resourceName: `${C}/campaignCriteria/100~11`, type: 'LOCATION_GROUP', status: 'ENABLED', negative: false } },
  ],
  campaign_shared_set: [{ campaignSharedSet: { resourceName: `${C}/campaignSharedSets/100~31`, sharedSet: `${C}/sharedSets/31` } }],
  campaign_asset: [
    { campaignAsset: { resourceName: `${C}/campaignAssets/100~41~SITELINK`, asset: `${C}/assets/41`, fieldType: 'SITELINK', status: 'ENABLED', source: 'ADVERTISER' } },
    { campaignAsset: { resourceName: `${C}/campaignAssets/100~42~CALLOUT`, asset: `${C}/assets/42`, fieldType: 'CALLOUT', status: 'ENABLED', source: 'AUTOMATICALLY_CREATED' } },
  ],
  ad_group: [
    { adGroup: { resourceName: `${C}/adGroups/200`, name: 'Eviction', status: 'ENABLED', type: 'SEARCH_STANDARD', cpcBidMicros: '1500000' } },
    { adGroup: { resourceName: `${C}/adGroups/201`, name: 'Dynamic', status: 'PAUSED', type: 'SEARCH_DYNAMIC_ADS' } },
  ],
  ad_group_criterion: [
    { adGroup: { resourceName: `${C}/adGroups/200` }, adGroupCriterion: { resourceName: `${C}/adGroupCriteria/200~1`, type: 'KEYWORD', status: 'ENABLED', negative: false, keyword: { text: 'eviction lawyer', matchType: 'EXACT' } } },
    { adGroup: { resourceName: `${C}/adGroups/200` }, adGroupCriterion: { resourceName: `${C}/adGroupCriteria/200~2`, type: 'KEYWORD', status: 'PAUSED', negative: false, keyword: { text: 'tenant rights', matchType: 'PHRASE' } } },
    { adGroup: { resourceName: `${C}/adGroups/201` }, adGroupCriterion: { resourceName: `${C}/adGroupCriteria/201~3`, type: 'WEBPAGE', status: 'ENABLED', negative: false, webpage: { criterionName: 'Housing', conditions: [{ operand: 'URL', operator: 'CONTAINS', argument: '/housing' }] } } },
  ],
  ad_group_bid_modifier: [],
  ad_group_ad: [
    { adGroup: { resourceName: `${C}/adGroups/200` }, adGroupAd: { resourceName: `${C}/adGroupAds/200~9`, status: 'PAUSED', ad: { type: 'RESPONSIVE_SEARCH_AD', finalUrls: ['https://legal-aid.example/eviction'], responsiveSearchAd: { headlines: [{ text: 'Eviction Help', pinnedField: 'HEADLINE_1', assetPerformanceLabel: 'BEST' }, { text: 'Free Consultation' }, { text: 'Call Today' }], descriptions: [{ text: 'Talk with an attorney.' }, { text: 'Request a consultation.' }], path1: 'eviction' } } } },
    { adGroup: { resourceName: `${C}/adGroups/201` }, adGroupAd: { resourceName: `${C}/adGroupAds/201~10`, status: 'ENABLED', ad: { type: 'EXPANDED_DYNAMIC_SEARCH_AD', expandedDynamicSearchAd: { description: 'Housing help.', description2: 'Free for eligible clients.' } } } },
    { adGroup: { resourceName: `${C}/adGroups/200` }, adGroupAd: { resourceName: `${C}/adGroupAds/200~11`, status: 'ENABLED', ad: { type: 'EXPANDED_TEXT_AD' } } },
  ],
  ad_group_asset: [],
  conversion_goal_campaign_config: [{ conversionGoalCampaignConfig: { resourceName: `${C}/conversionGoalCampaignConfigs/100`, goalConfigLevel: 'CAMPAIGN' } }],
}

test('a campaign copy keeps every level’s status, its exclusions, dynamic targets and shared lists, in one atomic mutate', async (t) => {
  const mutations = fakeGoogleAds(t, sourceRows, ({ mutateOperations }) => Response.json({
    mutateOperationResponses: mutateOperations.map((operation, index) => {
      const [kind] = Object.keys(operation) as [string]
      return { [kind.replace(/Operation$/u, 'Result')]: { resourceName: `${C}/created/${index}` } }
    }),
  }))
  const copied = await duplicateGoogleAdsSearchCampaign(adsConn, { sourceCampaignId: '100', name: 'Consultations copy' })
  assert.equal(mutations.length, 1)
  const operations = mutations[0]!.mutateOperations
  const created = (kind: string) => operations.filter(operation => operation[kind]).map(operation => operation[kind].create)

  // The shared budget and portfolio strategy are kept; no budget is created.
  assert.deepEqual(created('campaignBudgetOperation'), [])
  const [campaign] = created('campaignOperation')
  assert.equal(campaign.status, 'ENABLED')
  assert.equal(campaign.campaignBudget, `${C}/campaignBudgets/55`)
  assert.equal(campaign.biddingStrategy, `${C}/biddingStrategies/77`)
  assert.equal(campaign.targetSpend, undefined)
  assert.deepEqual(campaign.dynamicSearchAdsSetting, { domainName: 'legal-aid.example', languageCode: 'en' })
  assert.equal(campaign.containsEuPoliticalAdvertising, 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING')

  assert.deepEqual(created('campaignCriterionOperation'), [
    { status: 'ENABLED', negative: false, location: { geoTargetConstant: 'geoTargetConstants/2840' }, campaign: campaign.resourceName },
    { status: 'ENABLED', negative: true, location: { geoTargetConstant: 'geoTargetConstants/1014221' }, campaign: campaign.resourceName },
    { status: 'ENABLED', negative: true, keyword: { text: 'free', matchType: 'BROAD' }, campaign: campaign.resourceName },
  ])
  assert.deepEqual(created('campaignSharedSetOperation'), [{ campaign: campaign.resourceName, sharedSet: `${C}/sharedSets/31` }])
  assert.deepEqual(created('campaignAssetOperation'), [{ asset: `${C}/assets/41`, fieldType: 'SITELINK', status: 'ENABLED', campaign: campaign.resourceName }])

  const [eviction, dynamic] = created('adGroupOperation')
  assert.deepEqual([eviction.status, dynamic.status], ['ENABLED', 'PAUSED'])
  assert.deepEqual(created('adGroupCriterionOperation').map(criterion => [criterion.adGroup, criterion.status, criterion.keyword ?? criterion.webpage]), [
    [eviction.resourceName, 'ENABLED', { text: 'eviction lawyer', matchType: 'EXACT' }],
    [eviction.resourceName, 'PAUSED', { text: 'tenant rights', matchType: 'PHRASE' }],
    [dynamic.resourceName, 'ENABLED', { criterionName: 'Housing', conditions: [{ operand: 'URL', operator: 'CONTAINS', argument: '/housing' }] }],
  ])
  const ads = created('adGroupAdOperation')
  assert.deepEqual(ads.map(ad => [ad.adGroup, ad.status]), [[eviction.resourceName, 'PAUSED'], [dynamic.resourceName, 'ENABLED']])
  assert.deepEqual(ads[0].ad.responsiveSearchAd.headlines[0], { text: 'Eviction Help', pinnedField: 'HEADLINE_1' })
  assert.deepEqual(ads[1].ad.expandedDynamicSearchAd, { description: 'Housing help.', description2: 'Free for eligible clients.' })

  const campaignIndex = operations.findIndex(operation => operation.campaignOperation)
  assert.equal(copied.campaignId, String(campaignIndex))
  assert.deepEqual(copied.copies.find(copy => copy.resource_type === 'ad_group_ad' && copy.source === `${C}/adGroupAds/200~9`)?.copy, `${C}/created/${operations.findIndex(operation => operation.adGroupAdOperation)}`)
  assert.deepEqual(copied.skipped.map(item => [item.resource_type, item.source]), [
    ['campaign_criterion', `${C}/campaignCriteria/100~11`],
    ['campaign_asset', `${C}/campaignAssets/100~42~CALLOUT`],
    ['ad_group_ad', `${C}/adGroupAds/200~11`],
    ['conversion_goal_campaign_config', `${C}/conversionGoalCampaignConfigs/100`],
  ])
})

test('a refused copy names the source resource and Google’s error, and the retry sends the whole copy again', async (t) => {
  const standardSource = { ...sourceRows, campaign: [{ ...sourceRows.campaign[0], campaign: { ...sourceRows.campaign[0]!.campaign, biddingStrategy: undefined }, campaignBudget: { ...sourceRows.campaign[0]!.campaignBudget, explicitlyShared: false } }] }
  let attempt = 0
  const mutations = fakeGoogleAds(t, standardSource, ({ mutateOperations }) => {
    attempt += 1
    if (attempt === 1) {
      const index = mutateOperations.findIndex(operation => operation.adGroupCriterionOperation?.create.webpage)
      return Response.json({ error: { code: 400, details: [{ errors: [{ errorCode: { criterionError: 'INVALID_WEBPAGE_CONDITION' }, message: 'The webpage condition is invalid.', location: { fieldPathElements: [{ fieldName: 'mutate_operations', index }, { fieldName: 'ad_group_criterion_operation' }] } }] }] } }, { status: 400 })
    }
    return Response.json({ mutateOperationResponses: mutateOperations.map((operation, index) => ({ [Object.keys(operation)[0]!.replace(/Operation$/u, 'Result')]: { resourceName: `${C}/created/${index}` } })) })
  })
  await assert.rejects(duplicateGoogleAdsSearchCampaign(adsConn, { sourceCampaignId: '100', name: 'Copy' }),
    new RegExp(`INVALID_WEBPAGE_CONDITION: The webpage condition is invalid\\. \\(mutate_operations\\[\\d+\\] from ad_group_criterion ${C}/adGroupCriteria/201~3\\.ad_group_criterion_operation\\)`, 'u'))
  const copied = await duplicateGoogleAdsSearchCampaign(adsConn, { sourceCampaignId: '100', name: 'Copy' })
  // Google applied nothing from the refused request, so the retry is the same complete copy.
  assert.equal(mutations[1]!.mutateOperations.length, mutations[0]!.mutateOperations.length)
  assert.ok(copied.campaignId)
  // A non-shared budget becomes the copy’s own budget with the source amount; standard bidding is copied.
  const budget = mutations[1]!.mutateOperations[0]!.campaignBudgetOperation.create
  assert.deepEqual([budget.amountMicros, budget.explicitlyShared], ['20000000', false])
  assert.deepEqual(mutations[1]!.mutateOperations[1]!.campaignOperation.create.targetSpend, {})
})

test('validate_only sends the copy for Google to check and creates nothing', async (t) => {
  const mutations = fakeGoogleAds(t, sourceRows, () => Response.json({}))
  const checked = await duplicateGoogleAdsSearchCampaign(adsConn, { sourceCampaignId: '100', name: 'Copy', status: 'PAUSED', validateOnly: true })
  assert.equal(mutations[0]!.validateOnly, true)
  assert.equal(mutations[0]!.mutateOperations.find(operation => operation.campaignOperation)!.campaignOperation.create.status, 'PAUSED')
  assert.equal(checked.campaignId, null)
  assert.ok(checked.copies.every(copy => copy.copy === null))
})

test('standard bidding replaces a portfolio strategy in place and names a shared budget Google refuses it with', async (t) => {
  let refuse = false
  const mutations = fakeGoogleAds(t, { campaign: [{ campaignBudget: { id: '55', explicitlyShared: true, referenceCount: '3' } }] }, () => refuse
    ? Response.json({ error: { code: 400, details: [{ errors: [{ errorCode: { campaignError: 'NOT_COMPATIBLE_WITH_BIDDING_STRATEGY_TYPE' }, message: 'Not compatible.' }] }] } }, { status: 400 })
    : Response.json({ mutateOperationResponses: [{ campaignResult: { resourceName: `${C}/campaigns/100` } }] }))
  await updateGoogleAdsCampaign('token', 'dev', '1234567890', { campaignId: '100', bidding: { type: 'TARGET_IMPRESSION_SHARE', location: 'TOP_OF_PAGE', location_fraction_micros: 700000, cpc_bid_ceiling_micros: 3000000 } })
  assert.deepEqual(mutations[0]!.mutateOperations, [{ campaignOperation: {
    update: { resourceName: `${C}/campaigns/100`, targetImpressionShare: { location: 'TOP_OF_PAGE', locationFractionMicros: '700000', cpcBidCeilingMicros: '3000000' } },
    updateMask: 'targetImpressionShare.location,targetImpressionShare.locationFractionMicros,targetImpressionShare.cpcBidCeilingMicros',
  } }])
  await updateGoogleAdsCampaign('token', 'dev', '1234567890', { campaignId: '100', status: 'PAUSED', bidding: { type: 'MAXIMIZE_CONVERSIONS' } })
  assert.deepEqual(mutations[1]!.mutateOperations[0]!.campaignOperation.updateMask, 'status,maximizeConversions.targetCpaMicros')
  refuse = true
  await assert.rejects(updateGoogleAdsCampaign('token', 'dev', '1234567890', { campaignId: '100', bidding: { type: 'MAXIMIZE_CLICKS' } }),
    /NOT_COMPATIBLE_WITH_BIDDING_STRATEGY_TYPE: Not compatible\. Campaign 100 uses shared budget 55 with 3 campaigns; assign it another budget/u)
})

test('a shared-budget move changes only the named campaigns’ budget, in one atomic mutate', async (t) => {
  const mutations = fakeGoogleAds(t, {}, ({ mutateOperations }) => Response.json({ mutateOperationResponses: mutateOperations.map((operation, index) => operation.campaignBudgetOperation
    ? { campaignBudgetResult: { resourceName: `${C}/campaignBudgets/900` } }
    : { campaignResult: { resourceName: `${C}/campaigns/${index}` } }) }))
  const created = await assignGoogleAdsBudget(adsConn, { campaignIds: ['100', '101'], name: 'Housing shared', dailyBudgetAmountMicros: 50000000 })
  assert.equal(created.budgetId, '900')
  assert.deepEqual(mutations[0]!.mutateOperations, [
    { campaignBudgetOperation: { create: { resourceName: `${C}/campaignBudgets/-1`, name: 'Housing shared', amountMicros: '50000000', deliveryMethod: 'STANDARD', explicitlyShared: true } } },
    { campaignOperation: { update: { resourceName: `${C}/campaigns/100`, campaignBudget: `${C}/campaignBudgets/-1` }, updateMask: 'campaignBudget' } },
    { campaignOperation: { update: { resourceName: `${C}/campaigns/101`, campaignBudget: `${C}/campaignBudgets/-1` }, updateMask: 'campaignBudget' } },
  ])
  await assignGoogleAdsBudget(adsConn, { campaignIds: ['102'], budgetId: '55' })
  assert.deepEqual(mutations[1]!.mutateOperations, [{ campaignOperation: { update: { resourceName: `${C}/campaigns/102`, campaignBudget: `${C}/campaignBudgets/55` }, updateMask: 'campaignBudget' } }])
})
