import { releasedApp } from '~/server/utils/app-version'
import { readDashboardMemberResources, type MemberPane, type MemberResources } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, assertOrganizationWideAccess, memberAccessPrincipal, roleAllows } from '~/server/utils/member-access'
import { prepareOrganizationPlan } from '~/server/utils/billing-access'
import { organizationFeaturesFromRow, organizationFeaturesQuery } from '~/server/utils/cms-capabilities'
import { HTTPError, type H3Event } from 'nitro'
import { BUSINESS_PLAN_ID, GROWTH_PLAN_ID, STARTER_PLAN_ID } from '~/shared/billing-model'
import { getPlanEntitlements } from '~/server/utils/billing-entitlements'
import { vrboEnabled } from '~/server/integrations/channex/hosted-channel'
import { INTEGRATIONS, type IntegrationKey } from '~/shared/integrations'
import type { CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { integrationsListEndpoint } from '~/shared/catalog-routes'
import { applicationLocale } from '~/server/utils/localization'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { prepareConnectionSummary } from '~/server/utils/organization-settings'

const plans = [STARTER_PLAN_ID, GROWTH_PLAN_ID, BUSINESS_PLAN_ID] as const
/** The lowest plan that includes a capability: the one a locked screen offers. */
export const planIncluding = (entitlement: string) => plans.find(plan => getPlanEntitlements(plan)[entitlement] === true) ?? BUSINESS_PLAN_ID
export const connectionGroups = [{ id: 'sync', label: 'Sync' }, { id: 'connection', label: 'Connections' }]
const PLAN_NAMES: Record<'all' | typeof plans[number], string> = { all: 'cms.all', [STARTER_PLAN_ID]: 'cms.free_price', [GROWTH_PLAN_ID]: 'cms.growth_plan_name', [BUSINESS_PLAN_ID]: 'cms.business_plan_name' }
/** What each connection is for: the Connections list filters by it. */
const CATEGORIES = { channels: 'cms.channels', calendars: 'cms.calendars', marketing: 'cms.marketing', social: 'cms.social' } as const
type Category = keyof typeof CATEGORIES
const CATEGORY: Record<IntegrationKey | 'hostaway-migration', Category> = {
  'airbnb': 'channels', 'vrbo': 'channels', 'hostaway-migration': 'channels', 'google-calendar': 'calendars',
  'google-maps': 'marketing', 'google-analytics': 'marketing', 'google-search-console': 'marketing', 'google-ads': 'marketing', 'meta-ads': 'marketing',
  'facebook': 'social', 'instagram': 'social', 'youtube': 'social', 'discord': 'social',
}
/** The plan tabs the released Android app filters its own list with, in the viewer's language. */
const planFilters = (locale: string) => Object.entries(PLAN_NAMES).map(([value, name]) => ({ value, label: platformText(locale, name) }))

type Summary = ReturnType<ReturnType<typeof prepareConnectionSummary>['read']>
type ConnectionRow = CatalogRow & { group: 'sync' | 'connection'; plan: typeof plans[number] | null }

function target(summary: Summary, integration: IntegrationKey) {
  const key = integration.replaceAll('-', '_') as keyof Summary
  const connection = summary[key]
  if (!connection || Array.isArray(connection)) return null
  const name = 'target_name' in connection ? connection.target_name : 'calendar_name' in connection ? connection.calendar_name : null
  return {
    name: name && integration === 'instagram' ? `@${name}` : name && integration === 'discord' ? `#${name}` : name,
    problem: 'last_error' in connection ? connection.last_error : null,
    state: connection.status,
    account: 'account_id' in connection ? connection.account_id : null,
    owner: 'connected_through' in connection ? connection.connected_through : null,
  }
}

export async function connectionRows(
  { env, organization }: Pick<MemberResources, 'env' | 'organization'>, summary: Summary,
  { effective_plan, features, locale }: { effective_plan: Parameters<typeof getPlanEntitlements>[0]; features: readonly string[]; locale: string },
): Promise<ConnectionRow[]> {
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, key, values)
  const allowed = getPlanEntitlements(effective_plan)
  const base = `/dashboard/${encodeURIComponent(organization.slug)}/integrations`
  const maps = summary.google_maps
  const mapped = maps.filter(location => location.google_place_id).length
  const rows = INTEGRATIONS(locale).filter(item => (!item.feature || features.includes(item.feature))
    && (item.key !== 'vrbo' || vrboEnabled(env))).map((item): ConnectionRow => {
    const state = target(summary, item.key)
    const plan = item.entitlement ? planIncluding(item.entitlement) : STARTER_PLAN_ID
    const locked = item.entitlement && allowed[item.entitlement] !== true
    const status = locked ? undefined
      : item.key === 'google-maps' ? mapped ? 'success' : 'neutral'
        : state?.state === 'error' || state?.state === 'needs_review' ? 'error'
          : state && state.state !== 'disabled' && state.state !== 'not_connected' && state.state !== 'authorizing' ? 'success' : 'neutral'
    const description = locked ? t('cms_metadata.integrations.included_with_plan', { name: item.name, plan: t(PLAN_NAMES[plan]) })
      : item.key === 'google-maps' ? maps.length ? t('cms.value_1_of_value_2_connected', { value_1: mapped, value_2: maps.length }) : t('cms.no_locations_set')
        : item.key === 'vrbo' ? t('cms_metadata.integrations.listings')
          : state?.state === 'error' ? [state.name, t('cms.needs_attention')].filter(Boolean).join(' · ')
            : state?.state === 'needs_review' ? t('cms.needs_review')
              : state && status === 'success' ? state.name ?? t('cms.connected') : t('cms.not_connected')
    return {
      id: item.key, label: item.name, ...(status ? { note: { label: description, status: status === 'error' ? 'warning' : status } } : { summary: description }),
      selected_marker: true, group: item.group, plan, icon: item.logo,
      to: `${base}/${item.key}`, native: item.key === 'airbnb' || item.key === 'vrbo' ? `${item.key}-connections` : 'connection', query: { integration: item.key },
    }
  })
  if (await roleAllows({ ...organization, permissions: { settings: ['update'] } })) {
    rows.push({ id: 'webhooks', label: t('cms.reservation_webhooks'), group: 'connection', plan: null,
      to: `${base}/webhooks`, selected_marker: true, icon: 'i-lucide-webhook' })
  }
  if (features.includes('stays') && await roleAllows({ ...organization, permissions: { operations: ['update'] } })) {
    rows.push({
      id: 'hostaway-migration', label: t('cms.migrate_from_hostaway'), group: 'connection', plan: null,
      native: 'hostaway-migration', to: `${base}/hostaway-migration`, summary: t('cms.hostaway_export'), selected_marker: true, icon: 'i-lucide-repeat-2',
    })
  }
  return rows
}

export async function readDashboardConnections(event: H3Event, orgSlug?: string) {
  const plan = prepareDashboardConnections(applicationLocale(event))
  const read = await plan.read(await readDashboardMemberResources(event, { slug: orgSlug ?? null }, plan.queries))
  // The released app reads a connection's state as its summary and status, and has no screen for webhooks: a row without `native` fails its whole list.
  return { ...read, connections: !releasedApp(event) ? read.connections : read.connections.filter(row => row.id !== 'webhooks').map(({ note, ...row }) => note
    ? { ...row, summary: note.label, status: note.status === 'warning' ? 'error' as const : note.status } : row), connectionFilters: planFilters(applicationLocale(event)) }
}

/** The connections, the plan that unlocks each and the modules that show them, as statements read under the viewer's membership. */
function prepareDashboardConnections(locale: string) {
  const summary = prepareConnectionSummary({ sql: BATCH_VIEWER.organization })
  const plan = prepareOrganizationPlan({ sql: BATCH_VIEWER.organization })
  return { queries: [...summary.queries, plan.query, organizationFeaturesQuery({ sql: BATCH_VIEWER.organization })],
    async read(resources: MemberResources) {
      await assertOrganizationWideAccess(resources.db, memberAccessPrincipal(resources.organization, { env: resources.env }))
      const [subscription, featureRows] = resources.rows.slice(summary.queries.length)
      const integrations = summary.read(resources.rows.slice(0, summary.queries.length))
      const connections = await connectionRows(resources, integrations, { effective_plan: plan.read(subscription!, resources.organization.id),
        locale, features: organizationFeaturesFromRow(featureRows!.results[0] as Parameters<typeof organizationFeaturesFromRow>[0]) })
      return { success: true as const, settings: { integrations }, connectionGroups, connections }
    } }
}

/** What the business is connected to, as one list document: the syncs, then the linked accounts, filtered by what they are for. */
export function integrationsListPane(event: H3Event, slug: string, category: string): MemberPane<CatalogScreenDocument> {
  const connectionsPlan = prepareDashboardConnections(applicationLocale(event))
  return { slug, statements: connectionsPlan.queries, read: async resources => integrationsList(event, slug, category, (await connectionsPlan.read(resources)).connections) }
}

function integrationsList(event: H3Event, slug: string, requested: string, connections: ConnectionRow[]): CatalogScreenDocument {
  if (requested !== 'all' && !Object.hasOwn(CATEGORIES, requested)) throw new HTTPError({ statusCode: 400, message: `Unknown category: ${requested}`, data: { code: 'INVALID_CATEGORY', field: 'category' } })
  const locale = applicationLocale(event)
  const base = `/dashboard/${encodeURIComponent(slug)}/integrations`
  // Only the categories this business has a connection in are offered; one it has none in shows every connection under All.
  const present = (Object.keys(CATEGORIES) as Category[]).filter(id => connections.some(row => CATEGORY[row.id as keyof typeof CATEGORY] === id))
  const category = present.includes(requested as Category) ? requested : 'all'
  // A connection opened from a category's tab keeps the tab: the list beside it reads the category from the open page's query.
  const rows = connections.filter(row => category === 'all' || CATEGORY[row.id as keyof typeof CATEGORY] === category)
    .map(({ plan: _plan, ...row }) => category === 'all' || !row.to ? row : { ...row, to: `${row.to}${row.to.includes('?') ? '&' : '?'}${new URLSearchParams({ category })}` })
  return {
    title: platformText(locale, 'cms.connections'), presentation: dashboardPresentation, fields: [], image_size: 48,
    intro: { rows: [{ id: 'about', label: platformText(locale, 'cms.connect_the_accounts_you_already_use_a_sync_keeps_both_sides_in') }] },
    groups: [{ id: 'sync', label: platformText(locale, 'cms.syncing') }, { id: 'connection', label: platformText(locale, 'cms.connections') }], rows, auto_open: rows[0]?.to,
    filter_label: platformText(locale, 'cms.categories'), active_filter: category,
    filters: [{ value: 'all', label: platformText(locale, 'cms.all') }, ...present.map(id => ({ value: id, label: platformText(locale, CATEGORIES[id]) }))].map(({ value, label }) => ({ value, label,
      to: value === 'all' ? base : `${base}?${new URLSearchParams({ category: value })}`, document: { kind: 'catalog_screen' as const, endpoint: integrationsListEndpoint(slug, value) } })),
  }
}
