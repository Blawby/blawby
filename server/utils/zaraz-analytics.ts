import { execute, queryAll, queryFirst } from '~/server/db'
import { isPlatformSite } from '~/utils/site-routing'
import type { DomainEnv } from '~/server/utils/domains'
import { NATIVE_PAGEVIEW_ZARAZ_EVENT, ZARAZ_ANALYTICS_PURPOSE_ID, ZARAZ_CONSENT_COOKIE_NAME } from '~/utils/zaraz-consent'
import english from '~/i18n/locales/en'
import { linkedAccountAccessToken, type CloudflareEnv } from '~/server/utils/auth'
import { ensureGoogleAdsConversionTags, type GoogleAdsConversionTag } from '~/server/utils/google-ads'
import { CONVERSION_EVENT_CATALOG, GOOGLE_ADS_CONVERSIONS } from '~/utils/organization-conversion-events'

const ZARAZ_ANALYTICS_PURPOSE = {
  name: 'Google Analytics',
  description: `${english.legal.analytics_notice} ${english.legal.analytics_notice_link}.`,
}

function zarazConsentModalIntroHtml(platformOrigin: string) {
  const privacyUrl = new URL('/policies/privacy', platformOrigin)
  return `${english.legal.analytics_notice} <a href="${privacyUrl.href}">${english.legal.analytics_notice_link}</a>.`
}

export interface ZarazEnv extends DomainEnv, CloudflareEnv {
  CLOUDFLARE_API_TOKEN?: string
  NUXT_PUBLIC_PLATFORM_DOMAIN?: string
  /**
   * `absent` declares that this environment has no Zaraz zone of its own.
   * Staging, preview, local development and E2E run on copies of production's
   * rows, and the only Zaraz zone is production's, so reconciling from them
   * would rewrite production's tags. Production leaves it unset.
   */
  ZARAZ_ANALYTICS?: string
}

interface ZarazAction {
  actionType: string
  firingTriggers: string[]
  blockingTriggers?: string[]
  enabled: boolean
  data?: Record<string, unknown>
}

interface ZarazTool {
  component: string
  name: string
  enabled: boolean
  settings: Record<string, unknown>
  defaultFields?: Record<string, string | boolean>
  defaultPurpose?: string
  vendorName?: string
  vendorPolicyUrl?: string
  actions: Record<string, ZarazAction>
  [key: string]: unknown
}

interface ZarazTrigger {
  name?: string
  loadRules: Array<{ id?: string; match: string; op: string; value: string }>
  [key: string]: unknown
}

export interface ZarazConfig {
  tools: Record<string, ZarazTool>
  triggers: Record<string, ZarazTrigger | Record<string, unknown>>
  consent?: {
    enabled?: boolean
    hideModal?: boolean
    purposes?: Record<string, { name: string; description: string }>
    purposesWithTranslations?: Record<string, {
      name: Record<string, string>
      description: Record<string, string>
      order: number
    }>
    defaultLanguage?: string
    tcfCompliant?: boolean
    consentModalIntroHTML?: string
    customCSS?: string
    buttonTextTranslations?: {
      accept_all?: Record<string, string>
      confirm_my_choices?: Record<string, string>
      reject_all?: Record<string, string>
    }
    [key: string]: unknown
  }
  historyChange?: boolean
  variables?: Record<string, unknown>
  [key: string]: unknown
}

type CloudflareEnvelope<T> = {
  success: boolean
  result: T
  errors?: Array<{ message?: string }>
}

const CF_API_BASE = 'https://api.cloudflare.com/client/v4'
const LOCK_STALE_MS = 60_000
const LOCK_RETRY_DELAYS_MS = [100, 250, 500, 1_000, 2_000]
const TENANT_KEY_PREFIX = 'ga-tenant-'
const HOST_ROUTED_GA4_KEY = 'blawby-ga4'
const GA4_DESTINATION_VARIABLE_NAME = 'GA4 destination for hostname'
const GA4_MEASUREMENT_ID_PATTERN = '^G-[A-Z0-9]+$'
// Not under TENANT_KEY_PREFIX: it is shared by every GA4 tool and outlives any one tenant's.
const NATIVE_PAGEVIEW_TRIGGER_KEY = 'blawby-native-pageview'
const NATIVE_PAGEVIEW_EVENT_PATTERN = `^${NATIVE_PAGEVIEW_ZARAZ_EVENT}$`
const nativePageviewRule = { id: 'kc-native-pageview', match: '{{ client.__zarazTrack }}', op: 'MATCH_REGEX', value: NATIVE_PAGEVIEW_EVENT_PATTERN }
const excludeNativePageviewRule = { ...nativePageviewRule, id: 'kc-exclude-native-pageview', op: 'NOT_MATCH_REGEX' }
const GOOGLE_VENDOR_NAME = 'Google Analytics'
const GOOGLE_VENDOR_POLICY_URL = 'https://policies.google.com/privacy'

type ZarazPresence = 'present' | 'absent'

function requireZarazEnv(env: ZarazEnv): ZarazPresence {
  if (env.ZARAZ_ANALYTICS !== undefined) {
    if (env.ZARAZ_ANALYTICS !== 'absent') {
      throw new Error(`ZARAZ_ANALYTICS must be 'absent' or unset, not '${env.ZARAZ_ANALYTICS}'`)
    }
    if (env.CF_ZONE_ID || env.CF_PLATFORM_ZONE_ID) {
      throw new Error('ZARAZ_ANALYTICS=absent cannot be used with a Zaraz zone binding')
    }
    return 'absent'
  }
  if (!env.CF_ZONE_ID) throw new Error('CF_ZONE_ID is required')
  if (!env.CLOUDFLARE_API_TOKEN) throw new Error('CLOUDFLARE_API_TOKEN is required')
  return 'present'
}

async function zarazRequest<T>(zoneId: string, token: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${CF_API_BASE}/zones/${zoneId}/settings/zaraz/config`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
  })
  const payload = await response.json() as CloudflareEnvelope<T>
  if (!response.ok || !payload.success) {
    const message = payload.errors?.map(error => error.message).filter(Boolean).join('; ')
    throw new Error(message || `Cloudflare Zaraz API request failed (${response.status})`)
  }
  return payload.result
}

async function acquireLock(db: D1Database, zoneId: string): Promise<number> {
  const key = 'lease:zaraz:' + zoneId
  for (const delay of LOCK_RETRY_DELAYS_MS) {
    const now = new Date()
    const lease = await queryFirst<{ count: number }>(db, `
      INSERT INTO rate_limits (key, count, updated_at, expires_at) VALUES (?, 1, ?, ?)
      ON CONFLICT(key) DO UPDATE SET count = rate_limits.count + 1,
        updated_at = excluded.updated_at, expires_at = excluded.expires_at
      WHERE rate_limits.expires_at <= excluded.updated_at
      RETURNING count
    `, [key, now.toISOString(), new Date(now.getTime() + LOCK_STALE_MS).toISOString()])
    if (lease) return lease.count
    await new Promise(resolve => setTimeout(resolve, delay))
  }
  throw new Error('Timed out waiting for Zaraz configuration sync lock')
}

async function releaseLock(db: D1Database, zoneId: string, generation: number): Promise<void> {
  await execute(db, `UPDATE rate_limits SET expires_at = ? WHERE key = ? AND count = ?`,
    [new Date().toISOString(), 'lease:zaraz:' + zoneId, generation])
}

function tenantKey(organizationId: string): string {
  return `${TENANT_KEY_PREFIX}${organizationId}`
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function tenantPageLocationRegex(hostnames: string[]): string {
  return `^(${hostnames.map(escapeRegex).join('|')})$`
}

function configureZarazConsentManagement(config: ZarazConfig, platformOrigin: string) {
  config.consent ||= {}
  config.consent.enabled = true
  // The site notice asks for a choice on first visit. Cookie preferences opens
  // Zaraz's own modal to change that answer later.
  config.consent.hideModal = true
  config.consent.cookieName = ZARAZ_CONSENT_COOKIE_NAME
  config.consent.defaultLanguage = 'en'
  config.consent.tcfCompliant = false
  const intro = zarazConsentModalIntroHtml(platformOrigin)
  config.consent.consentModalIntroHTML = intro
  config.consent.consentModalIntroHTMLWithTranslations = { en: intro }
  config.consent.customCSS = ''
  config.consent.buttonTextTranslations = {
    accept_all: { en: 'Accept' },
    confirm_my_choices: { en: 'Confirm my choices' },
    reject_all: { en: 'Reject' },
  }
  config.consent.purposes ||= {}
  config.consent.purposes[ZARAZ_ANALYTICS_PURPOSE_ID] = ZARAZ_ANALYTICS_PURPOSE
  config.consent.purposesWithTranslations = {
    ...config.consent.purposesWithTranslations,
    [ZARAZ_ANALYTICS_PURPOSE_ID]: {
      name: { en: ZARAZ_ANALYTICS_PURPOSE.name },
      description: { en: ZARAZ_ANALYTICS_PURPOSE.description },
      order: 0,
    },
  }
  // Cloudflare Zaraz omits the client Consent API (`window.zaraz.consent`) unless at
  // least one enabled tool binds the consent purpose. Keep GA4 tools under Consent Mode v2
  // (no `defaultPurpose`) while anchoring `kc_analytics` on a non-firing custom-html tool.
  config.triggers ||= {}
  config.triggers['kc-consent-never'] = {
    name: 'Consent purpose anchor (never fires)',
    loadRules: [{ id: 'kc-consent-never-rule', match: '{{ client.__zarazTrack }}', op: 'MATCH_REGEX', value: '^__kc_consent_anchor_never__$' }],
    excludeRules: [],
  }
  config.tools ||= {}
  config.tools['kc-consent-anchor'] = {
    type: 'component',
    component: 'custom-html',
    name: 'Analytics Consent Purpose',
    enabled: true,
    permissions: [],
    settings: {},
    defaultFields: {},
    defaultPurpose: ZARAZ_ANALYTICS_PURPOSE_ID,
    vendorName: 'Blawby',
    vendorPolicyUrl: new URL('/policies/privacy', platformOrigin).href,
    blockingTriggers: [],
    actions: {
      Noop: {
        actionType: 'custom-html',
        enabled: true,
        firingTriggers: ['kc-consent-never'],
        blockingTriggers: [],
        data: { html: '' },
      },
    },
  }
}

function makeTenantPageviewTrigger(name: string, hostnames: string[], match = '{{ system.page.url.hostname }}', value = tenantPageLocationRegex(hostnames)): ZarazTrigger {
  return {
    name,
    description: 'Fires when the Blawby collector reports a recorded native pageview on matching hosts',
    loadRules: [
      { ...nativePageviewRule },
      { id: 'kc-tenant-hostname', match, op: 'MATCH_REGEX', value },
    ],
    excludeRules: [],
  }
}

function makeTenantTracksTrigger(name: string, hostnames: string[], baseAllTracks?: ZarazTrigger, match = '{{ system.page.url.hostname }}', value = tenantPageLocationRegex(hostnames)): ZarazTrigger {
  const baseRules = (baseAllTracks?.loadRules && Array.isArray(baseAllTracks.loadRules) && baseAllTracks.loadRules.length)
    ? baseAllTracks.loadRules
    : [
        { id: 'rul1', match: '{{ client.__zarazTrack }}', op: 'NOT_MATCH_REGEX', value: '^__zaraz.*' },
        { id: 'rul2', match: '{{ client.__zarazEcommerce }}', op: 'NOT_MATCH_REGEX', value: 'true' },
        { id: 'pgv2', match: '{{ client.__zarazTrack }}', op: 'NOT_MATCH_REGEX', value: '^Pageview$' },
        { ...excludeNativePageviewRule },
      ]
  return {
    name,
    description: 'All zaraz.track() calls on matching hosts',
    loadRules: [
      ...baseRules.filter(rule => rule.id !== 'kc-tenant-hostname'),
      { id: 'kc-tenant-hostname', match, op: 'MATCH_REGEX', value },
    ],
    excludeRules: [],
  }
}

function makeTenantOtherHostsTrigger(name: string, hostnames: string[], match = '{{ system.page.url.hostname }}', value = tenantPageLocationRegex(hostnames)): ZarazTrigger {
  return {
    name,
    description: 'Blocks this tenant GA4 tool (including ecommerce) on other hostnames',
    loadRules: [
      { id: 'kc-exclude-other-hosts', match, op: 'NOT_MATCH_REGEX', value },
    ],
    excludeRules: [],
  }
}

function firingTriggersForAction(action: ZarazAction, pageviewKey: string, tracksKey: string): string[] {
  // A page view is sent to GA only when the collector reports that the native pageview was accepted;
  // Zaraz's own automatic pageview trigger (page load and history changes) never fires it.
  if (action.actionType === 'pageview') return [pageviewKey]
  if (action.actionType === 'event') return [tracksKey]
  return action.firingTriggers?.length ? action.firingTriggers : [pageviewKey]
}

function cleanActionData(key: string, data: Record<string, unknown> | undefined) {
  if (!data || key !== 'AllTracks' || !('conversion' in data)) return data
  const cleaned = Object.fromEntries(Object.entries(data).filter(([field]) => field !== 'conversion'))
  return Object.keys(cleaned).length ? cleaned : undefined
}

function scopeActionsToTrigger(actions: Record<string, ZarazAction> | undefined, pageviewKey: string, tracksKey: string) {
  const source = actions && Object.keys(actions).length
    ? actions
    : { AllPageviews: { actionType: 'pageview', firingTriggers: [], enabled: true } }
  return Object.fromEntries(Object.entries(source).map(([key, action]) => {
    const data = cleanActionData(key, action.data as Record<string, unknown> | undefined)
    const { data: _rawData, ...rest } = action
    return [
      key,
      {
        ...rest,
        ...(data !== undefined ? { data } : {}),
        firingTriggers: firingTriggersForAction(action, pageviewKey, tracksKey),
        blockingTriggers: [],
        enabled: action.enabled !== false,
      },
    ]
  }))
}

function isGa4Tool(tool: ZarazTool | undefined): tool is ZarazTool {
  return tool?.component === 'google-analytics_v4'
}

function ga4ToolTemplate(config: ZarazConfig): ZarazTool | undefined {
  return Object.values(config.tools ?? {}).find(tool =>
    isGa4Tool(tool) && tool.defaultFields
  )
}

function zarazFieldMap(value: unknown): Record<string, string | boolean> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(
    Object.entries(value).filter(([, fieldValue]) =>
      typeof fieldValue === 'string' || typeof fieldValue === 'boolean'
    ),
  )
}

function upsertGa4Tool(
  config: ZarazConfig,
  key: string,
  input: {
    name: string
    measurementId: string
    pageviewTriggerKey: string
    tracksTriggerKey: string
    blockingTriggers: string[]
    existing?: ZarazTool
    template?: ZarazTool
  },
) {
  const existing = input.existing
  const template = input.template ?? (existing?.defaultFields ? existing : ga4ToolTemplate(config))
  const tool: ZarazTool = {
    ...template,
    ...existing,
    component: 'google-analytics_v4',
    name: existing?.name || input.name,
    enabled: true,
    settings: { ...(template?.settings ?? {}), ...(existing?.settings ?? {}), tid: input.measurementId },
    defaultFields: {
      ...zarazFieldMap(template?.defaultFields),
      ...zarazFieldMap(existing?.defaultFields),
      user_id: '{{ client.user_id }}',
    },
    vendorName: GOOGLE_VENDOR_NAME,
    vendorPolicyUrl: GOOGLE_VENDOR_POLICY_URL,
    blockingTriggers: input.blockingTriggers,
    actions: scopeActionsToTrigger(existing?.actions ?? template?.actions, input.pageviewTriggerKey, input.tracksTriggerKey),
  }
  delete tool.defaultPurpose
  config.tools[key] = tool
}

function upsertTenantZarazAnalytics(
  config: ZarazConfig,
  input: ZarazAnalyticsTenant,
  template?: ZarazTool,
) {
  if (!input.measurementId || !input.hostnames.length) return
  config.triggers ||= {}
  config.tools ||= {}
  // No automatic single-page-application pageviews: the collector sends each one, manually, after the
  // native record accepted it.
  config.historyChange = false
  config.triggers[NATIVE_PAGEVIEW_TRIGGER_KEY] = {
    name: 'Native pageview accepted',
    description: 'Fires when the Blawby collector reports a recorded native pageview',
    loadRules: [{ ...nativePageviewRule }],
    excludeRules: [],
  }
  const allTracks = config.triggers.AllTracks as ZarazTrigger | undefined
  if (allTracks) {
    allTracks.loadRules = [
      ...allTracks.loadRules.filter(rule => rule.id !== excludeNativePageviewRule.id),
      { ...excludeNativePageviewRule },
    ]
  }
  const key = tenantKey(input.organizationId)
  const tracksKey = `${key}-tracks`
  const otherHostsKey = `${key}-other-hosts`
  config.triggers[key] = makeTenantPageviewTrigger(`Tenant native pageview accepted (${input.organizationId})`, input.hostnames)
  config.triggers[tracksKey] = makeTenantTracksTrigger(`Tenant tracks (${input.organizationId})`, input.hostnames, allTracks)
  config.triggers[otherHostsKey] = makeTenantOtherHostsTrigger(`Tenant host guard (${input.organizationId})`, input.hostnames)
  upsertGa4Tool(config, key, {
    name: `Tenant GA4 (${input.organizationId})`,
    measurementId: input.measurementId,
    pageviewTriggerKey: key,
    tracksTriggerKey: tracksKey,
    blockingTriggers: [otherHostsKey],
    existing: config.tools[key],
    template,
  })
}

function removeUndesiredAnalyticsConfig(
  config: ZarazConfig,
  desiredToolKeys: Set<string>,
  desiredTriggerKeys: Set<string>,
): number {
  let removedTools = 0
  for (const key of Object.keys(config.tools ?? {})) {
    if ((key === 'ga-platform' || key.startsWith(TENANT_KEY_PREFIX)) && isGa4Tool(config.tools[key]) && !desiredToolKeys.has(key)) {
      Reflect.deleteProperty(config.tools, key)
      removedTools += 1
    }
  }
  for (const key of Object.keys(config.triggers ?? {})) {
    if ((key === 'ga-platform' || key.startsWith(TENANT_KEY_PREFIX)) && !desiredTriggerKeys.has(key)) {
      Reflect.deleteProperty(config.triggers, key)
    }
  }
  return removedTools
}

interface ActiveTenantAnalyticsRow {
  organization_id: string
  theme_id: string
  ga4_measurement_id: string
  domain: string
  type: string
  dns_target: string | null
}

export interface ZarazAnalyticsConfigChanges {
  configuredTenants: number
  removedAnalyticsTools: number
  updated: boolean
}

/**
 * `zaraz_absent` is this environment declaring it has no Zaraz zone
 * (ZARAZ_ANALYTICS=absent): nothing was read or written, so it carries zero
 * changes and callers report it rather than a reconciliation.
 */
export type ZarazAnalyticsReconciliationResult = ZarazAnalyticsConfigChanges & {
  status: 'reconciled' | 'zaraz_absent'
}

export interface ZarazAnalyticsTenant {
  organizationId: string
  measurementId: string
  hostnames: string[]
}

/** Key-order-independent serialization: the change check compares content, not the order assignments happened in. */
function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v).sort().map(k => [k, (v as Record<string, unknown>)[k]]))
      : v)
}

interface PlatformZarazTemplate {
  tool: ZarazTool
  allTracks: ZarazTrigger
}

// Each enabled instance of the managed component registers its own pageview
// listener. Hostname triggers on four actions still produced four /g/collect
// requests. Resolve the destination on one instance, including for ecommerce.
function configureHostRoutedGa4(config: ZarazConfig, tenants: ZarazAnalyticsTenant[], template?: ZarazTool): number {
  const sharedKey = HOST_ROUTED_GA4_KEY
  const tracksKey = `${sharedKey}-tracks`
  const otherHostsKey = `${sharedKey}-other-hosts`
  const routes = new Map<string, { organizationId: string; measurementId: string }>()
  for (const { organizationId, measurementId, hostnames } of tenants) {
    if (!/^G-[A-Z0-9]+$/.test(measurementId) || !hostnames.length) {
      throw new Error('Every linked Zaraz tenant requires a GA4 measurement ID and a hostname')
    }
    for (const rawHostname of hostnames) {
      const host = rawHostname.toLowerCase()
      if (!/^[a-z0-9.-]+$/.test(host) || new URL(`https://${host}`).hostname !== host) {
        throw new Error('Invalid hostname in Zaraz GA4 routing')
      }
      const previous = routes.get(host)
      if (previous && (previous.organizationId !== organizationId || previous.measurementId !== measurementId)) {
        throw new Error(`Conflicting Zaraz GA4 routes for ${host}`)
      }
      routes.set(host, { organizationId, measurementId })
    }
  }
  const hosts = [...routes.keys()].sort()
  const table = Object.fromEntries(hosts.map(host => [host, routes.get(host)!.measurementId]))
  // The managed sender accepts destination parameters from event data, including
  // inside ecommerce. Application events never supply these reserved fields.
  const trustedHost = '$type(system.page.url.hostname) = "string" and $not($exists(client.tid)) and $not($exists(client.ecommerce.tid)) ? $lowercase(system.page.url.hostname) : ""'
  const destinationFor = (routesJson: string) => `{{ ($routes := ${routesJson}; $host := (${trustedHost}); $host in $keys($routes) ? $lookup($routes, $host) : "") }}`
  const destination = destinationFor(JSON.stringify(table))
  const variables = config.variables ?? {}
  const namedVariables = Object.entries(variables).filter(([, variable]) =>
    typeof variable === 'object' && variable !== null && 'name' in variable && variable.name === GA4_DESTINATION_VARIABLE_NAME)
  if (namedVariables.length > 1) throw new Error('Multiple Zaraz GA4 destination variables have the same name')
  const variableKey = namedVariables[0]?.[0] ?? 'blawbyGa4Destination'
  const destinationRef = `{{ variable.${variableKey} }}`
  if (!/^[A-Za-z0-9]+$/.test(variableKey) || destinationRef.length > 128) {
    throw new Error('Invalid Zaraz variable ID for a GA4 trigger')
  }
  const existingVariable = variables[variableKey] as { name?: string; type?: string; value?: string } | undefined
  const alreadyManaged = config.tools[sharedKey]?.settings.tid === destinationRef
  const formerRoutes = typeof existingVariable?.value === 'string'
    ? existingVariable.value.match(/^\{\{ \(\$routes := (\{(?:"[a-z0-9.-]+":"G-[A-Z0-9]+"(?:,"[a-z0-9.-]+":"G-[A-Z0-9]+")*)?\});/)?.[1] : undefined
  const mayUpdateRoutes = existingVariable?.value === destinationFor('{}')
    || (alreadyManaged && formerRoutes !== undefined && existingVariable?.value === destinationFor(formerRoutes))
  if (Object.hasOwn(variables, variableKey) && (!existingVariable || existingVariable.name !== GA4_DESTINATION_VARIABLE_NAME || existingVariable.type !== 'string'
    || (existingVariable.value !== destination && !mayUpdateRoutes))) {
    throw new Error('A conflicting Zaraz GA4 destination variable prevents safe adoption')
  }
  const owned = (key: string) => key === sharedKey || key === 'ga-platform' || key.startsWith(TENANT_KEY_PREFIX)
  const desiredTools = new Set(tenants.map(tenant => tenantKey(tenant.organizationId)))
  const obsoleteTriggers = new Set<string>()
  const retainedTriggers = new Set<string>()
  let common: ZarazTool | undefined
  function routedTool(key: string, tool: ZarazTool): ZarazTool {
    const remap = (trigger: string) => {
      if (trigger === key) return sharedKey
      if (trigger === `${key}-tracks`) return tracksKey
      if (trigger === `${key}-other-hosts`) return otherHostsKey
      return trigger
    }
    if (tool.defaultFields?.tid !== undefined || Object.values(tool.actions).some(action => action.data?.tid !== undefined)) {
      throw new Error('A configured GA4 field overrides the hostname measurement destination')
    }
    const actions = Object.fromEntries(Object.entries(tool.actions).map(([id, action]) => {
      const firingTriggers = action.firingTriggers.map(remap).map(trigger => {
        if (action.actionType === 'pageview' && (trigger === 'Pageview' || trigger === NATIVE_PAGEVIEW_TRIGGER_KEY)) return sharedKey
        if (action.actionType === 'event' && trigger === 'AllTracks') return tracksKey
        return trigger
      })
      const data = cleanActionData(id, action.data)
      const { data: _rawData, ...rest } = action
      const blockingTriggers = [...new Set([...(action.blockingTriggers ?? []).map(remap), otherHostsKey])]
      return [id, { ...rest, ...(data !== undefined ? { data } : {}), firingTriggers, blockingTriggers }]
    }))
    if (tool.blockingTriggers !== undefined && !Array.isArray(tool.blockingTriggers)) {
      throw new Error('Invalid GA4 tool blocking triggers')
    }
    const blocks = (tool.blockingTriggers as string[] | undefined) ?? []
    return { ...tool, name: 'Blawby GA4', settings: { ...tool.settings, tid: destinationRef },
      blockingTriggers: [...new Set([...blocks.map(remap), otherHostsKey])], actions }
  }
  let removed = 0
  for (const [key, tool] of Object.entries(config.tools)) {
    if (!isGa4Tool(tool) || !owned(key)) {
      if (key === sharedKey || (isGa4Tool(tool) && tool.enabled && hosts.length)) {
        throw new Error('An unmanaged GA4 sender or occupied shared tool key prevents isolated delivery')
      }
      continue
    }
    if (hosts.length && (key === sharedKey || desiredTools.has(key) || key === 'ga-platform')) {
      if (desiredTools.has(key)) {
        const legacy = config.triggers[key] as ZarazTrigger | undefined
        const hostRule = legacy?.loadRules?.find(rule => rule.id === 'kc-tenant-hostname')
        if (hostRule) {
          const oldHosts = hostRule.value.slice(2, -2).split('|').map(host => host.replaceAll('\\.', '.'))
          if (hostRule.op !== 'MATCH_REGEX' || hostRule.value !== tenantPageLocationRegex(oldHosts)
            || oldHosts.some(host => !routes.has(host) || tenantKey(routes.get(host)!.organizationId) !== key)) {
            throw new Error('The GA4 migration would lose or reassign an existing hostname')
          }
        }
      }
      const candidate = routedTool(key, tool)
      if (common && stableStringify(common) !== stableStringify(candidate)) {
        throw new Error('GA4 senders differ in settings, consent, permissions or actions beyond hostname routing')
      }
      common = candidate
    }
    if (key !== sharedKey || !hosts.length) {
      removed++
      for (const trigger of [key, `${key}-tracks`, `${key}-other-hosts`]) obsoleteTriggers.add(trigger)
    }
  }
  if (hosts.length && !common) {
    const base = template ?? {
      type: 'component', component: 'google-analytics_v4', name: 'Blawby GA4', enabled: true,
      vendorName: GOOGLE_VENDOR_NAME, vendorPolicyUrl: GOOGLE_VENDOR_POLICY_URL,
      settings: { ecommerce: true }, defaultFields: { user_id: '{{ client.user_id }}' },
      actions: {
        AllPageviews: { actionType: 'pageview', enabled: true, firingTriggers: [sharedKey] },
        AllTracks: { actionType: 'event', enabled: true, firingTriggers: [tracksKey], data: { en: '{{ client.__zarazTrack }}' } },
      },
    }
    // A separate zone can supply the template with trigger IDs from its own tenant tool.
    const templateKey = template && Object.values(template.actions).find(action => action.actionType === 'pageview')?.firingTriggers[0]
    common = routedTool(templateKey ?? sharedKey, base)
  }
  for (const [key, tool] of Object.entries(config.tools)) {
    if (isGa4Tool(tool) && owned(key)) Reflect.deleteProperty(config.tools, key)
  }
  if (common || alreadyManaged) {
    // The dashboard caps both trigger fields at 128 characters. Keep the full
    // hostname lookup in one native String Variable and test its resolved ID.
    // If the last tenant disconnects, existing references resolve to an empty ID.
    variables[variableKey] = { ...existingVariable, name: GA4_DESTINATION_VARIABLE_NAME, type: 'string', value: destination }
    config.variables = variables
  }
  if (common) {
    config.historyChange = false
    config.tools[sharedKey] = common
    const baseTracks = config.triggers.AllTracks as ZarazTrigger | undefined
    const tracks = makeTenantTracksTrigger('GA4 events on linked hosts', hosts, baseTracks, destinationRef, GA4_MEASUREMENT_ID_PATTERN)
    if (!tracks.loadRules.some(rule => rule.id === excludeNativePageviewRule.id)) tracks.loadRules.push({ ...excludeNativePageviewRule })
    config.triggers[sharedKey] = makeTenantPageviewTrigger('GA4 native pageviews on linked hosts', hosts, destinationRef, GA4_MEASUREMENT_ID_PATTERN)
    config.triggers[tracksKey] = tracks
    config.triggers[otherHostsKey] = makeTenantOtherHostsTrigger('Unlinked GA4 host or conflicting destination', hosts, destinationRef, GA4_MEASUREMENT_ID_PATTERN)
  }
  for (const tool of Object.values(config.tools)) {
    for (const trigger of Array.isArray(tool.blockingTriggers) ? tool.blockingTriggers : []) retainedTriggers.add(trigger)
    for (const action of Object.values(tool.actions ?? {})) {
      for (const trigger of [...(action.firingTriggers ?? []), ...(action.blockingTriggers ?? [])]) retainedTriggers.add(trigger)
    }
  }
  for (const key of obsoleteTriggers) {
    if (!retainedTriggers.has(key)) Reflect.deleteProperty(config.triggers, key)
  }
  return removed
}

export interface ZarazGoogleAdsTenant {
  organizationId: string
  hostnames: string[]
  /** The site's consultation schedule page, for the schedule page visit conversion. */
  schedulePath: string | null
  tags: GoogleAdsConversionTag[]
}

const GOOGLE_ADS_TOOL_KEY = 'blawby-google-ads'
const GOOGLE_ADS_TRIGGER_PREFIX = 'blawby-ads-'

/**
 * One Google Ads tool sends every connected site's conversions. Each site's actions fire only on its own
 * hostnames and carry its own conversion ID and label, which override the tool's. Its pageview action is
 * what stores the ad click (`gclid`) the visitor landed with, so a later conversion is attributed to it.
 */
function configureGoogleAds(config: ZarazConfig, tenants: ZarazGoogleAdsTenant[]) {
  for (const key of Object.keys(config.triggers)) {
    if (key.startsWith(GOOGLE_ADS_TRIGGER_PREFIX)) Reflect.deleteProperty(config.triggers, key)
  }
  const actions: Record<string, ZarazAction> = {}
  for (const tenant of [...tenants].sort((a, b) => a.organizationId.localeCompare(b.organizationId))) {
    if (!tenant.hostnames.length || !tenant.tags.length) continue
    // A rule holds at most 128 characters, so a site's hostnames are split across as many triggers as they need; any one fires the action.
    const hostGroups: string[][] = []
    for (const hostname of tenant.hostnames) {
      const group = hostGroups.at(-1)
      if (group && tenantPageLocationRegex([...group, hostname]).length <= 128) group.push(hostname)
      else hostGroups.push([hostname])
    }
    if (hostGroups.some(group => tenantPageLocationRegex(group).length > 128)) throw new Error(`Zaraz cannot hold a Google Ads hostname rule for ${tenant.organizationId}: one hostname exceeds 128 characters`)
    const prefix = `${GOOGLE_ADS_TRIGGER_PREFIX}${tenant.organizationId}`
    const fireOn = (key: string, name: string, rules: ZarazTrigger['loadRules']) => hostGroups.map((group, index) => {
      const trigger = index ? `${key}-${index}` : key
      config.triggers[trigger] = { name, loadRules: [...rules, { id: 'kc-ads-hostname', match: '{{ system.page.url.hostname }}', op: 'MATCH_REGEX', value: tenantPageLocationRegex(group) }], excludeRules: [] }
      return trigger
    })
    // Blawby's native pageview is the page load Zaraz sees on a tenant site, as for GA4; Zaraz's automatic one is not used.
    actions[`${prefix}-landing`] = { actionType: 'pageview', enabled: true, firingTriggers: fireOn(`${prefix}-landing`, `Google Ads landing (${tenant.organizationId})`, [{ ...nativePageviewRule }]), blockingTriggers: [], data: {} }
    for (const tag of tenant.tags) {
      const conversion = GOOGLE_ADS_CONVERSIONS.find(candidate => candidate.name === tag.name)!
      const slug = tag.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')
      let rules: ZarazTrigger['loadRules']
      if (conversion.event) {
        rules = [{ id: 'kc-ads-event', match: '{{ client.__zarazTrack }}', op: 'EQUALS', value: CONVERSION_EVENT_CATALOG[conversion.event].ga4!.name }]
        if (conversion.stage) rules.push({ id: 'kc-ads-stage', match: '{{ client.stage }}', op: 'EQUALS', value: conversion.stage })
      } else {
        if (!tenant.schedulePath) continue
        rules = [
          { ...nativePageviewRule },
          { id: 'kc-ads-path', match: '{{ system.page.url.pathname }}', op: 'MATCH_REGEX', value: `^(/[a-z]{2}(-[A-Za-z]+)?)?${escapeRegex(tenant.schedulePath.replace(/\/$/, ''))}/?$` },
        ]
      }
      actions[`${prefix}-${slug}`] = { actionType: 'conversion', enabled: true, firingTriggers: fireOn(`${prefix}-${slug}`, `${tag.name} (${tenant.organizationId})`, rules), blockingTriggers: [], data: { conversionId: tag.conversionId, label: tag.label } }
    }
  }
  const first = Object.values(actions).find(action => action.actionType === 'conversion')
  if (!first) {
    Reflect.deleteProperty(config.tools, GOOGLE_ADS_TOOL_KEY)
    return
  }
  const existing = config.tools[GOOGLE_ADS_TOOL_KEY]
  config.tools[GOOGLE_ADS_TOOL_KEY] = {
    ...existing,
    type: 'component', component: 'google-ads', name: 'Blawby Google Ads', enabled: true,
    permissions: ['client_network_requests', 'access_client_kv'],
    // Required by the tool; every action names its own site's conversion ID.
    settings: { conversionId: first.data!.conversionId },
    defaultFields: {},
    vendorName: 'Google Ads', vendorPolicyUrl: GOOGLE_VENDOR_POLICY_URL,
    blockingTriggers: [],
    actions,
  }
}

export function reconcileZarazAnalyticsConfig(
  config: ZarazConfig,
  input: {
    tenants: ZarazAnalyticsTenant[]
    platformOrigin: string
    platformTemplate?: PlatformZarazTemplate
    routeByHostname?: boolean
    googleAds?: ZarazGoogleAdsTenant[]
  },
): ZarazAnalyticsConfigChanges {
  config.triggers ||= {}
  config.tools ||= {}
  const before = stableStringify(config)
  // The product page's ecommerce events (Product Viewed, Checkout Started)
  // reach the GA4 tools' ecommerce action only when the zone enables Zaraz's
  // ecommerce API.
  config.settings = { ...(config.settings as Record<string, unknown> | undefined), ecommerce: true }
  if (input.tenants.length && (!input.routeByHostname || !config.tools['kc-consent-anchor'])) {
    configureZarazConsentManagement(config, input.platformOrigin)
  } else if (!input.tenants.length) {
    delete config.tools?.['kc-consent-anchor']
    delete config.triggers?.['kc-consent-never']
  }
  if (input.platformTemplate && !config.triggers.AllTracks) {
    config.triggers.AllTracks = structuredClone(input.platformTemplate.allTracks)
  }
  let removedAnalyticsTools: number
  if (input.routeByHostname) {
    removedAnalyticsTools = configureHostRoutedGa4(config, input.tenants, input.platformTemplate?.tool)
  } else {
    const desiredToolKeys = new Set(input.tenants.map(tenant => tenantKey(tenant.organizationId)))
    const desiredTriggerKeys = new Set([...desiredToolKeys].flatMap(key => [key, `${key}-tracks`, `${key}-other-hosts`]))
    for (const tenant of input.tenants) upsertTenantZarazAnalytics(config, tenant, input.platformTemplate?.tool)
    removedAnalyticsTools = removeUndesiredAnalyticsConfig(config, desiredToolKeys, desiredTriggerKeys)
  }
  configureGoogleAds(config, input.googleAds ?? [])

  return {
    configuredTenants: input.tenants.length,
    removedAnalyticsTools,
    updated: stableStringify(config) !== before,
  }
}

export async function reconcileZarazAnalytics(
  env: ZarazEnv,
  db: D1Database,
): Promise<ZarazAnalyticsReconciliationResult> {
  if (requireZarazEnv(env) === 'absent') {
    return { status: 'zaraz_absent', configuredTenants: 0, removedAnalyticsTools: 0, updated: false }
  }

  const rows = await queryAll<ActiveTenantAnalyticsRow>(db, `
    SELECT o.id AS organization_id,
           o.theme_id,
           analytics.measurement_id AS ga4_measurement_id,
           domain.domain, domain.type, domain.dns_target
      FROM organization o
      JOIN organization_integrations analytics
        ON analytics.organization_id = o.id AND analytics.provider = 'google_analytics'
      JOIN organization_domains domain
        ON domain.organization_id = o.id
     WHERE o.status = 'active'
       AND o.onboarding_status = 'active'
       AND domain.status = 'active'
     ORDER BY o.id, domain.domain
  `)

  const tenants = new Map<string, {
    measurementId: string
    hostnames: string[]
  }>()
  for (const row of rows) {
    const existing = tenants.get(row.organization_id)
    if (existing) {
      existing.hostnames.push(row.domain.toLowerCase())
      continue
    }
    tenants.set(row.organization_id, {
      measurementId: row.ga4_measurement_id,
      hostnames: [row.domain.toLowerCase()],
    })
  }

  // A site whose Google Ads is connected has its conversions sent through the account's own tags.
  const adsRows = await queryAll<{ organization_id: string; account_id: string; target_id: string; consultation: number; schedule_path: string | null; domain: string }>(db, `
    SELECT o.id AS organization_id, ads.account_id, ads.target_id, o.consultation_settings_json IS NOT NULL AS consultation,
           o.consultation_settings_json ->> '$.schedule_path' AS schedule_path, domain.domain
      FROM organization o
      JOIN organization_integrations ads ON ads.organization_id = o.id AND ads.provider = 'google_ads'
      JOIN organization_domains domain ON domain.organization_id = o.id
     WHERE o.status = 'active' AND o.onboarding_status = 'active' AND domain.status = 'active'
     ORDER BY o.id, domain.domain
  `)
  const adsByOrganization = new Map<string, { accountId: string; customerId: string; consultation: boolean; schedulePath: string | null; hostnames: string[] }>()
  for (const row of adsRows) {
    const entry = adsByOrganization.get(row.organization_id)
      ?? { accountId: row.account_id, customerId: row.target_id, consultation: row.consultation === 1, schedulePath: row.schedule_path, hostnames: [] }
    entry.hostnames.push(row.domain.toLowerCase())
    adsByOrganization.set(row.organization_id, entry)
  }
  // Each account gets the actions its site needs, whenever it was connected. One account Google refuses
  // loses only its own conversions: the others are still configured, and the refusal fails the sync after.
  const adsReads = await Promise.allSettled([...adsByOrganization].map(async ([organizationId, ads]) => {
    const { accessToken } = await linkedAccountAccessToken(env, ads.accountId)
    const tags = await ensureGoogleAdsConversionTags({ accessToken, developerToken: env.GOOGLE_ADS_DEVELOPER_TOKEN, customerId: ads.customerId }, ads.consultation)
    return { organizationId, hostnames: [...new Set(ads.hostnames)].sort(), schedulePath: ads.schedulePath, tags }
  }))
  const googleAds: ZarazGoogleAdsTenant[] = adsReads.flatMap(read => read.status === 'fulfilled' ? [read.value] : [])
  const adsFailures = [...adsByOrganization.keys()].flatMap((organizationId, index) => {
    const read = adsReads[index]!
    return read.status === 'rejected' ? [new Error(`Google Ads conversions for ${organizationId} could not be read`, { cause: read.reason })] : []
  })

  const platformUrl = new URL(env.NUXT_PUBLIC_PLATFORM_DOMAIN ?? '')
  if (platformUrl.protocol !== 'https:') throw new Error('Zaraz requires an HTTPS platform origin')
  const saasZone = env.CF_ZONE_ID!
  const token = env.CLOUDFLARE_API_TOKEN!
  const platformZone = env.CF_PLATFORM_ZONE_ID
  const zones = [{ id: saasZone, tenants: [...tenants].map(([organizationId, tenant]) => ({
    organizationId,
    measurementId: tenant.measurementId,
    hostnames: [...new Set(tenant.hostnames)].sort(),
  })), googleAds }]
  let platformTemplateKey: string | undefined
  if (platformZone) {
    const separateZones = platformZone !== saasZone
    const tenantHosts = zones[0]!.tenants
    let platformTenants = tenantHosts
    if (separateZones) {
      // Custom hostnames all live in the SaaS zone.
      const hostedByPlatformZone = (hostname: string) =>
        hostname === platformUrl.hostname || hostname.endsWith(`.${platformUrl.hostname}`)
      const selectHosts = (matches: (hostname: string) => boolean) => tenantHosts
        .map(tenant => ({ ...tenant, hostnames: tenant.hostnames.filter(matches) }))
        .filter(tenant => tenant.hostnames.length > 0)
      platformTenants = selectHosts(hostedByPlatformZone)
      zones[0]!.tenants = selectHosts(hostname => !hostedByPlatformZone(hostname))
      const selectAdsHosts = (matches: (hostname: string) => boolean) => googleAds
        .map(tenant => ({ ...tenant, hostnames: tenant.hostnames.filter(matches) }))
        .filter(tenant => tenant.hostnames.length > 0)
      zones[0]!.googleAds = selectAdsHosts(hostname => !hostedByPlatformZone(hostname))
      zones.push({ id: platformZone, tenants: platformTenants, googleAds: selectAdsHosts(hostedByPlatformZone) })
    }
    const platformIds = new Set(rows.filter(row => isPlatformSite({ themeId: row.theme_id })).map(row => row.organization_id))
    if (platformIds.size > 1) throw new Error('More than one linked organization runs the platform site')
    const platformId = [...platformIds][0]
    const analytics = platformId ? tenants.get(platformId) : undefined
    if (platformId && analytics?.measurementId) {
      if (separateZones) platformTemplateKey = tenantKey(platformId)
      const platformTenant = platformTenants.find(tenant => tenant.organizationId === platformId)
      if (platformTenant) {
        platformTenant.hostnames = [...new Set([...platformTenant.hostnames, platformUrl.hostname])].sort()
      } else platformTenants.push({
        organizationId: platformId,
        measurementId: analytics.measurementId,
        hostnames: [platformUrl.hostname],
      })
    }
  }

  const result: ZarazAnalyticsReconciliationResult = {
    status: 'reconciled', configuredTenants: tenants.size, removedAnalyticsTools: 0, updated: false,
  }
  let platformTemplate: PlatformZarazTemplate | undefined
  for (const zone of zones) {
    const generation = await acquireLock(db, zone.id)
    try {
      const input = { tenants: zone.tenants, platformOrigin: platformUrl.origin, routeByHostname: zone.id === platformZone,
        platformTemplate: zone.id === platformZone ? platformTemplate : undefined, googleAds: zone.googleAds }
      const config = await zarazRequest<ZarazConfig>(zone.id, token)
      const changes = reconcileZarazAnalyticsConfig(config, input)
      if (changes.updated) {
        await zarazRequest<ZarazConfig>(zone.id, token, { method: 'PUT', body: JSON.stringify(config) })
        const persisted = await zarazRequest<ZarazConfig>(zone.id, token)
        if (reconcileZarazAnalyticsConfig(persisted, input).updated) {
          throw new Error(`Zaraz zone ${zone.id} did not retain the reconciled native analytics settings`)
        }
      }
      if (zone.id === saasZone && platformTemplateKey) {
        const tool = config.tools[platformTemplateKey]
        const allTracks = config.triggers.AllTracks
        if (!isGa4Tool(tool) || !allTracks || !Array.isArray(allTracks.loadRules)
          || !Object.values(tool.actions).some(action => action.actionType === 'event' && action.enabled)) {
          throw new Error('The existing platform Zaraz tool must support ordinary events before it can be configured on the separate platform zone')
        }
        platformTemplate = { tool, allTracks: allTracks as ZarazTrigger }
      }
      result.removedAnalyticsTools += changes.removedAnalyticsTools
      result.updated ||= changes.updated
    } finally {
      await releaseLock(db, zone.id, generation)
    }
  }
  if (adsFailures.length) throw new AggregateError(adsFailures, `Zaraz is configured without the Google Ads conversions of ${adsFailures.length} site(s)`)
  return result
}
