import assert from 'node:assert/strict'
import test from 'node:test'
import { reconcileZarazAnalyticsConfig, type ZarazConfig } from '../../server/utils/zaraz-analytics.ts'

test('reconciliation removes duplicate GA senders and gates pageviews without a system pageload trigger', () => {
  const tool = { component: 'google-analytics_v4', name: 'GA', enabled: true, settings: { tid: 'G-TEST' }, actions: {
    AllPageviews: { actionType: 'pageview', enabled: true, firingTriggers: ['Pageview'] },
    AllTracks: { actionType: 'event', enabled: true, firingTriggers: ['AllTracks'] },
  } }
  const config: ZarazConfig = { tools: { 'ga-platform': tool, 'ga-tenant-platform': structuredClone(tool), 'unrelated-ga': {
    ...tool,
    actions: {
      AllPageviews: { ...tool.actions.AllPageviews, firingTriggers: ['blawby-native-pageview'] },
      AllTracks: { ...tool.actions.AllTracks, blockingTriggers: ['blawby-native-pageview'] },
    },
  } },
    triggers: { AllTracks: { loadRules: [
      { id: 'kc-exclude-native-pageview', match: '{{ client.__zarazTrack }}', op: 'NOT_MATCH_REGEX', value: '^stale$' },
    ] }, 'blawby-native-pageview': { loadRules: [] } }, historyChange: true }
  const input = { platformOrigin: 'https://example.com', tenants: [{ organizationId: 'platform', measurementId: 'G-TEST', hostnames: ['example.com'] }] }
  assert.equal(reconcileZarazAnalyticsConfig(config, input).removedAnalyticsTools, 1)
  assert.equal(config.historyChange, false)
  assert.deepEqual(config.tools['unrelated-ga']!.settings, tool.settings)
  assert.match(config.consent!.consentModalIntroHTML!, /https:\/\/example\.com\/policies\/privacy/)
  assert.deepEqual(config.tools['ga-tenant-platform']!.actions.AllPageviews!.firingTriggers, ['ga-tenant-platform'])
  assert.deepEqual(config.tools['ga-tenant-platform']!.actions.AllTracks!.firingTriggers, ['ga-tenant-platform-tracks'])
  assert.deepEqual(config.tools['ga-tenant-platform']!.actions.AllPageviews!.blockingTriggers, [])
  assert.deepEqual(config.tools['ga-tenant-platform']!.actions.AllTracks!.blockingTriggers, [])
  assert.deepEqual(config.triggers['ga-tenant-platform']!.loadRules, [
    { id: 'kc-native-pageview', match: '{{ client.__zarazTrack }}', op: 'MATCH_REGEX', value: '^blawby_native_pageview$' },
    { id: 'kc-tenant-hostname', match: '{{ system.page.url.hostname }}', op: 'MATCH_REGEX', value: '^(example\\.com)$' },
  ])
  assert.equal(config.triggers['blawby-native-pageview']!.system, undefined)
  assert.deepEqual(config.tools['unrelated-ga']!.actions.AllPageviews!.firingTriggers, ['blawby-native-pageview'])
  assert.deepEqual(config.tools['unrelated-ga']!.actions.AllTracks!.blockingTriggers, ['blawby-native-pageview'])
  assert.deepEqual(config.triggers.AllTracks!.loadRules, [{ id: 'kc-exclude-native-pageview', match: '{{ client.__zarazTrack }}', op: 'NOT_MATCH_REGEX', value: '^blawby_native_pageview$' }])
  assert.equal(reconcileZarazAnalyticsConfig(config, input).updated, false)
})

test('a blank platform zone inherits the linked tool’s events and withdraws it when disconnected', () => {
  const tool = {
    component: 'google-analytics_v4', name: 'Existing platform GA4', enabled: true,
    defaultPurpose: 'kc_analytics',
    settings: { tid: 'G-LINKED', ecommerce: true },
    actions: {
      AllPageviews: { actionType: 'pageview', enabled: true, firingTriggers: ['blawby-native-pageview'] },
      AllTracks: { actionType: 'event', enabled: true, firingTriggers: ['AllTracks'], data: { en: '{{ client.__zarazTrack }}' } },
    },
  }
  const config: ZarazConfig = { tools: {}, triggers: {} }
  const platformOrigin = 'https://blawby.com'
  const platformTemplate = { tool, allTracks: { name: 'All Tracks', loadRules: [
    { match: '{{ client.__zarazEcommerce }}', op: 'NOT_MATCH_REGEX', value: 'true' },
  ] } }
  const input = { platformOrigin, platformTemplate, tenants: [{ organizationId: 'platform', measurementId: 'G-LINKED', hostnames: ['blawby.com'] }] }
  assert.equal(reconcileZarazAnalyticsConfig(config, input).updated, true)
  const installed = config.tools['ga-tenant-platform']!
  assert.deepEqual(installed.settings, { tid: 'G-LINKED', ecommerce: true })
  assert.deepEqual(installed.actions.AllTracks, { ...tool.actions.AllTracks, firingTriggers: ['ga-tenant-platform-tracks'], blockingTriggers: [] })
  assert.deepEqual(installed.actions.AllPageviews!.firingTriggers, ['ga-tenant-platform'])
  assert.deepEqual(installed.actions.AllPageviews!.blockingTriggers, [])
  assert.equal(installed.defaultPurpose, undefined)
  assert.equal(config.tools['kc-consent-anchor']?.type, 'component')
  assert.deepEqual(config.tools['kc-consent-anchor']?.permissions, [])
  assert.equal(config.tools['kc-consent-anchor']?.defaultPurpose, 'kc_analytics')
  assert.deepEqual(config.tools['kc-consent-anchor']?.defaultFields, {})
  assert.deepEqual(config.tools['kc-consent-anchor']?.actions.Noop?.firingTriggers, ['kc-consent-never'])
  assert.equal(config.settings?.ecommerce, true)
  assert.deepEqual(config.triggers.AllTracks!.loadRules, [
    ...platformTemplate.allTracks.loadRules,
    { id: 'kc-exclude-native-pageview', match: '{{ client.__zarazTrack }}', op: 'NOT_MATCH_REGEX', value: '^blawby_native_pageview$' },
  ])
  assert.deepEqual(config.triggers['ga-tenant-platform']!.loadRules, [
    { id: 'kc-native-pageview', match: '{{ client.__zarazTrack }}', op: 'MATCH_REGEX', value: '^blawby_native_pageview$' },
    { id: 'kc-tenant-hostname', match: '{{ system.page.url.hostname }}', op: 'MATCH_REGEX', value: '^(blawby\\.com)$' },
  ])
  assert.deepEqual(config.triggers['ga-tenant-platform-tracks']!.loadRules, [
    ...platformTemplate.allTracks.loadRules,
    { id: 'kc-exclude-native-pageview', match: '{{ client.__zarazTrack }}', op: 'NOT_MATCH_REGEX', value: '^blawby_native_pageview$' },
    { id: 'kc-tenant-hostname', match: '{{ system.page.url.hostname }}', op: 'MATCH_REGEX', value: '^(blawby\\.com)$' },
  ])
  assert.equal(reconcileZarazAnalyticsConfig(config, input).updated, false)
  assert.equal(reconcileZarazAnalyticsConfig(config, { platformOrigin, tenants: [] }).removedAnalyticsTools, 1)
  assert.equal(config.tools['ga-tenant-platform'], undefined)
  assert.equal(config.tools['kc-consent-anchor'], undefined)
  assert.equal(config.triggers['kc-consent-never'], undefined)
  assert.equal(config.triggers['ga-tenant-platform'], undefined)
  assert.equal(config.triggers['ga-tenant-platform-tracks'], undefined)
})

test('a separate zone retains its existing per-tenant firing and blocking triggers', () => {
  const config: ZarazConfig = { tools: {}, triggers: {} }
  const input = {
    platformOrigin: 'https://blawby.com',
    tenants: [
      { organizationId: 'ncls', measurementId: 'G-NCLS', hostnames: ['northcarolinalegalservices.org', 'www.northcarolinalegalservices.org'] },
      { organizationId: 'cedar', measurementId: 'G-CEDAR', hostnames: ['cedar-legal.blawby.com'] },
      { organizationId: 'platform', measurementId: 'G-PLATFORM', hostnames: ['blawby.com'] },
    ],
  }
  assert.equal(reconcileZarazAnalyticsConfig(config, input).configuredTenants, 3)

  // Verify each tenant has its own isolated pageview firing trigger
  const nclsPageviewTrigger = config.triggers['ga-tenant-ncls'] as { loadRules: Array<{ match: string; op: string; value: string }> }
  const cedarPageviewTrigger = config.triggers['ga-tenant-cedar'] as { loadRules: Array<{ match: string; op: string; value: string }> }
  const platformPageviewTrigger = config.triggers['ga-tenant-platform'] as { loadRules: Array<{ match: string; op: string; value: string }> }

  assert.deepEqual(config.tools['ga-tenant-ncls']!.actions.AllPageviews.firingTriggers, ['ga-tenant-ncls'])
  assert.deepEqual(config.tools['ga-tenant-cedar']!.actions.AllPageviews.firingTriggers, ['ga-tenant-cedar'])
  assert.deepEqual(config.tools['ga-tenant-platform']!.actions.AllPageviews.firingTriggers, ['ga-tenant-platform'])
  assert.deepEqual(config.tools['ga-tenant-ncls']!.blockingTriggers, ['ga-tenant-ncls-other-hosts'])
  assert.deepEqual(config.tools['ga-tenant-cedar']!.blockingTriggers, ['ga-tenant-cedar-other-hosts'])
  assert.deepEqual(config.tools['ga-tenant-platform']!.blockingTriggers, ['ga-tenant-platform-other-hosts'])

  const nclsBlockTrigger = config.triggers['ga-tenant-ncls-other-hosts'] as { loadRules: Array<{ match: string; op: string; value: string }> }
  assert.equal(nclsBlockTrigger.loadRules[0]?.op, 'NOT_MATCH_REGEX')
  const nclsBlockRegex = new RegExp(nclsBlockTrigger.loadRules[0]!.value)
  assert.equal(nclsBlockRegex.test('www.potteryhousekrabi.com'), false)
  assert.equal(nclsBlockRegex.test('www.northcarolinalegalservices.org'), true)

  // Check NCLS host rule
  const nclsHostRule = nclsPageviewTrigger.loadRules.find(r => r.match === '{{ system.page.url.hostname }}')!
  const nclsRegex = new RegExp(nclsHostRule.value)
  assert.equal(nclsRegex.test('www.northcarolinalegalservices.org'), true)
  assert.equal(nclsRegex.test('northcarolinalegalservices.org'), true)
  assert.equal(nclsRegex.test('cedar-legal.blawby.com'), false)
  assert.equal(nclsRegex.test('blawby.com'), false)

  // Check Cedar host rule
  const cedarHostRule = cedarPageviewTrigger.loadRules.find(r => r.match === '{{ system.page.url.hostname }}')!
  const cedarRegex = new RegExp(cedarHostRule.value)
  assert.equal(cedarRegex.test('cedar-legal.blawby.com'), true)
  assert.equal(cedarRegex.test('www.northcarolinalegalservices.org'), false)
  assert.equal(cedarRegex.test('blawby.com'), false)

  // Check Platform host rule
  const platformHostRule = platformPageviewTrigger.loadRules.find(r => r.match === '{{ system.page.url.hostname }}')!
  const platformRegex = new RegExp(platformHostRule.value)
  assert.equal(platformRegex.test('blawby.com'), true)
  assert.equal(platformRegex.test('www.northcarolinalegalservices.org'), false)
  assert.equal(platformRegex.test('cedar-legal.blawby.com'), false)
})

test('reconciliation strips legacy conversion flag from AllTracks.data and cleans up host-guard triggers on disconnect', () => {
  const config: ZarazConfig = {
    tools: {
      'ga-tenant-ncls': {
        component: 'google-analytics_v4',
        name: 'NCLS',
        enabled: true,
        settings: { tid: 'G-NCLS', ecommerce: true },
        actions: {
          AllPageviews: { actionType: 'pageview', enabled: true, firingTriggers: [] },
          AllTracks: { actionType: 'event', enabled: true, firingTriggers: [], data: { conversion: true, en: '{{ client.__zarazTrack }}' } },
        },
      },
    },
    triggers: {},
  }
  reconcileZarazAnalyticsConfig(config, {
    platformOrigin: 'https://blawby.com',
    tenants: [{ organizationId: 'ncls', measurementId: 'G-NCLS', hostnames: ['www.northcarolinalegalservices.org'] }],
  })
  assert.deepEqual(config.tools['ga-tenant-ncls']!.actions.AllTracks.data, { en: '{{ client.__zarazTrack }}' })
  assert.ok(config.triggers['ga-tenant-ncls-other-hosts'])
  assert.equal(reconcileZarazAnalyticsConfig(config, {
    platformOrigin: 'https://blawby.com',
    tenants: [{ organizationId: 'ncls', measurementId: 'G-NCLS', hostnames: ['www.northcarolinalegalservices.org'] }],
  }).removedAnalyticsTools, 0)
  reconcileZarazAnalyticsConfig(config, { platformOrigin: 'https://blawby.com', tenants: [] })
  assert.equal(config.triggers['ga-tenant-ncls-other-hosts'], undefined)
})

const linkedSites = {
  platformOrigin: 'https://platform.example',
  routeByHostname: true,
  tenants: [
    { organizationId: 'alpha', measurementId: 'G-ALPHA', hostnames: ['alpha.example', 'www.alpha.example'] },
    { organizationId: 'beta', measurementId: 'G-BETA', hostnames: ['beta.example'] },
  ],
}

function existingSenders(): ZarazConfig {
  const tools = Object.fromEntries(linkedSites.tenants.map(tenant => {
    const key = 'ga-tenant-' + tenant.organizationId
    return [key, {
      type: 'component', component: 'google-analytics_v4', name: tenant.organizationId, enabled: true,
      settings: { tid: tenant.measurementId, 'ga-audiences': true, hideOriginalIP: false },
      permissions: ['server_network_requests'], defaultFields: { user_id: '{{ client.user_id }}' },
      defaultPurpose: 'analytics', blockingTriggers: [key + '-other-hosts'],
      actions: {
        AllPageviews: { actionType: 'pageview', enabled: true, firingTriggers: [key] },
        AllTracks: { actionType: 'event', enabled: true, firingTriggers: [key + '-tracks'], data: { en: '{{ client.__zarazTrack }}' } },
        Ecommerce: { actionType: 'ecommerce', enabled: true, firingTriggers: ['Ecommerce'], blockingTriggers: ['existing-consent-trigger'] },
      },
    }]
  }))
  return { tools, triggers: {} }
}

test('the shared zone has one GA4 listener and a hostname-specific destination for every accepted event', () => {
  const config = existingSenders()
  const alpha = structuredClone(config.tools['ga-tenant-alpha']!)
  assert.equal(reconcileZarazAnalyticsConfig(config, linkedSites).removedAnalyticsTools, 2)
  assert.deepEqual(Object.keys(config.tools).filter(key => config.tools[key]!.component === 'google-analytics_v4'), ['blawby-ga4'])
  const shared = config.tools['blawby-ga4']!
  const ref = '{{ variable.blawbyGa4Destination }}'
  assert.equal(shared.settings.tid, ref)
  const routingVariable = () => config.variables?.blawbyGa4Destination as { name: string; type: string; value: string }
  assert.equal(routingVariable().type, 'string')
  assert.match(routingVariable().value, /"alpha\.example":"G-ALPHA","beta\.example":"G-BETA","www\.alpha\.example":"G-ALPHA"/)
  assert.deepEqual({ ...shared.settings, tid: alpha.settings.tid }, alpha.settings)
  assert.equal(shared.defaultPurpose, alpha.defaultPurpose)
  assert.deepEqual(shared.defaultFields, alpha.defaultFields)
  assert.deepEqual(shared.permissions, alpha.permissions)
  assert.deepEqual(shared.actions.Ecommerce, { ...alpha.actions.Ecommerce, blockingTriggers: ['existing-consent-trigger', 'blawby-ga4-other-hosts'] })
  assert.deepEqual(shared.actions.AllTracks!.data, alpha.actions.AllTracks!.data)
  assert.deepEqual(shared.actions.AllPageviews!.firingTriggers, ['blawby-ga4'])
  assert.deepEqual(shared.actions.AllTracks!.firingTriggers, ['blawby-ga4-tracks'])
  assert.deepEqual(shared.blockingTriggers, ['blawby-ga4-other-hosts'])
  const [rule] = config.triggers['blawby-ga4-other-hosts']!.loadRules as Array<{ match: string; op: string; value: string }>
  assert.equal(rule!.match, ref)
  assert.equal(rule!.op, 'NOT_MATCH_REGEX')
  const allowed = new RegExp(rule!.value)
  assert.equal(allowed.test('G-ALPHA'), true)
  assert.equal(allowed.test(''), false)
  assert.equal(reconcileZarazAnalyticsConfig(config, { ...linkedSites, tenants: [...linkedSites.tenants].reverse() }).updated, false)
  reconcileZarazAnalyticsConfig(config, { ...linkedSites, tenants: [linkedSites.tenants[1]!] })
  assert.match(routingVariable().value, /\{"beta\.example":"G-BETA"\}/)
  assert.equal(reconcileZarazAnalyticsConfig(config, { ...linkedSites, tenants: [] }).removedAnalyticsTools, 1)
  assert.equal(config.tools['blawby-ga4'], undefined)
  assert.equal(reconcileZarazAnalyticsConfig(config, linkedSites).updated, true)
  assert.match(routingVariable().value, /"alpha\.example":"G-ALPHA"/)
})

test('all shared GA4 triggers use bounded variable comparisons even with many long hostname aliases', () => {
  const config = existingSenders()
  const tenants = linkedSites.tenants.map(tenant => ({ ...tenant, hostnames: [
    ...tenant.hostnames, ...Array.from({ length: 10 }, (_, n) => `subdomain-${n}.lengthy-alias.${tenant.organizationId}.example`),
  ] }))
  reconcileZarazAnalyticsConfig(config, { ...linkedSites, tenants })
  const ref = config.tools['blawby-ga4']!.settings.tid
  for (const key of ['blawby-ga4', 'blawby-ga4-tracks', 'blawby-ga4-other-hosts']) {
    const rules = config.triggers[key]!.loadRules as Array<{ match: string; op: string; value: string }>
    assert.ok(rules.every(rule => rule.match.length <= 128 && rule.value.length <= 128))
    const destinationRule = rules.find(rule => rule.match === ref)
    assert.equal(destinationRule?.value, '^G-[A-Z0-9]+$')
    assert.equal(destinationRule?.op, key.endsWith('other-hosts') ? 'NOT_MATCH_REGEX' : 'MATCH_REGEX')
  }
  const variable = config.variables!.blawbyGa4Destination as { value: string }
  for (const tenant of tenants) for (const host of tenant.hostnames) assert.ok(variable.value.includes(JSON.stringify(host)))
})

test('adopts the configured String Variable ID and leaves unrelated variables intact', () => {
  const config = existingSenders()
  const reference = existingSenders()
  reconcileZarazAnalyticsConfig(reference, linkedSites)
  const definition = reference.variables!.blawbyGa4Destination
  config.variables = { abc123: definition, unrelated: { name: 'My variable', type: 'string', value: 'keep' } }
  const unrelated = structuredClone(config.variables.unrelated)
  const conflicts = structuredClone(config)
  conflicts.variables!.abc123 = { name: 'GA4 destination for hostname', type: 'string', value: 'manual' }
  assert.throws(() => reconcileZarazAnalyticsConfig(conflicts, linkedSites), /conflicting Zaraz/)
  const duplicate = structuredClone(config)
  duplicate.variables!.other = definition
  assert.throws(() => reconcileZarazAnalyticsConfig(duplicate, linkedSites), /Multiple Zaraz/)
  reconcileZarazAnalyticsConfig(config, linkedSites)
  assert.equal(config.tools['blawby-ga4']!.settings.tid, '{{ variable.abc123 }}')
  assert.deepEqual(config.variables.unrelated, unrelated)
  const edited = structuredClone(config)
  edited.variables!.abc123 = { name: 'GA4 destination for hostname', type: 'string', value: 'hand-edited' }
  assert.throws(() => reconcileZarazAnalyticsConfig(edited, linkedSites), /conflicting Zaraz/)
  assert.equal(reconcileZarazAnalyticsConfig(config, linkedSites).updated, false)
})

test('the shared zone refuses conflicting ownership, vendor settings, field overrides and unmanaged GA4 senders', () => {
  const config = existingSenders()
  const alpha = config.tools['ga-tenant-alpha']!
  assert.throws(() => reconcileZarazAnalyticsConfig(structuredClone(config), { ...linkedSites,
    tenants: [...linkedSites.tenants, { organizationId: 'third', hostnames: ['ALPHA.EXAMPLE'], measurementId: 'G-THIRD' }],
  }), /Conflicting Zaraz GA4 routes/)
  const different = structuredClone(config)
  different.tools['ga-tenant-beta']!.settings.hideOriginalIP = true
  assert.throws(() => reconcileZarazAnalyticsConfig(different, linkedSites), /differ in settings/)
  const manual = structuredClone(config)
  manual.tools.manual = alpha
  assert.throws(() => reconcileZarazAnalyticsConfig(manual, linkedSites), /unmanaged GA4/)
  alpha.actions.AllPageviews!.data = { tid: 'G-ELSEWHERE' }
  assert.throws(() => reconcileZarazAnalyticsConfig(config, linkedSites), /overrides the hostname/)
})

test('migration preserves hostname aliases, custom trigger references and configured consent', () => {
  const config = existingSenders()
  reconcileZarazAnalyticsConfig(config, { ...linkedSites, routeByHostname: false })
  const existingConsent = { ...config.consent!, defaultLanguage: 'fr' }
  config.consent = existingConsent
  config.tools['external-component'] = {
    component: 'custom-html', name: 'Existing tool', enabled: true, settings: {},
    actions: { Track: { actionType: 'custom-html', enabled: true, firingTriggers: ['ga-tenant-alpha'] } },
  }
  const withoutAlias = { ...linkedSites, tenants: [
    { ...linkedSites.tenants[0]!, hostnames: ['alpha.example'] }, linkedSites.tenants[1]!,
  ] }
  assert.throws(() => reconcileZarazAnalyticsConfig(structuredClone(config), withoutAlias), /lose or reassign/)
  const originalRule = structuredClone(config.triggers['ga-tenant-alpha'])
  reconcileZarazAnalyticsConfig(config, linkedSites)
  assert.deepEqual(config.consent, existingConsent)
  assert.deepEqual(config.triggers['ga-tenant-alpha'], originalRule)
  assert.equal(config.triggers['ga-tenant-beta'], undefined)
  assert.equal(config.triggers['ga-tenant-alpha-other-hosts'], undefined)
})
