import { readDashboardMemberResources, type MemberPane, type MemberResources } from '~/server/utils/dashboard-context'
import { BATCH_VIEWER, assertOrganizationWideAccess, memberAccessPrincipal, roleAllows } from '~/server/utils/member-access'
import { prepareOrganizationPlan } from '~/server/utils/billing-access'
import { organizationFeaturesFromRow, organizationFeaturesQuery } from '~/server/utils/cms-capabilities'
import { HTTPError, type H3Event } from 'nitro'
import { BUSINESS_PLAN_ID, GROWTH_PLAN_ID, STARTER_PLAN_ID } from '~/shared/billing-model'
import { getPlanEntitlements } from '~/server/utils/billing-entitlements'
import { vrboEnabled } from '~/server/integrations/channex/hosted-channel'
import { INTEGRATIONS, type IntegrationKey } from '~/shared/integrations'
import { integrationsListEndpoint, type CatalogRow, type CatalogScreenDocument } from '~/shared/catalog-screen'
import { applicationLocale } from '~/server/utils/localization'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { prepareConnectionSummary } from '~/server/utils/organization-settings'

const plans = [STARTER_PLAN_ID, GROWTH_PLAN_ID, BUSINESS_PLAN_ID] as const
const planLabel = (plan: string) => plan === STARTER_PLAN_ID ? 'Free' : plan.charAt(0).toUpperCase() + plan.slice(1)
/** The lowest plan that includes a capability: the one a locked screen offers. */
export const planIncluding = (entitlement: string) => plans.find(plan => getPlanEntitlements(plan)[entitlement] === true) ?? BUSINESS_PLAN_ID
export const connectionGroups = [{ id: 'sync', label: 'Sync' }, { id: 'connection', label: 'Connections' }]
const PLAN_NAMES: Record<'all' | typeof plans[number], string> = { all: 'cms.all', [STARTER_PLAN_ID]: 'cms.free_price', [GROWTH_PLAN_ID]: 'cms.growth_plan_name', [BUSINESS_PLAN_ID]: 'cms.business_plan_name' }
/** The plan tabs over the Connections list, in the viewer's language; the released Android app filters its own list with them. */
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
  { effective_plan, features }: { effective_plan: Parameters<typeof getPlanEntitlements>[0]; features: readonly string[] },
): Promise<ConnectionRow[]> {
  const allowed = getPlanEntitlements(effective_plan)
  const base = `/dashboard/${encodeURIComponent(organization.slug)}/integrations`
  const maps = summary.google_maps
  const mapped = maps.filter(location => location.google_place_id).length
  const rows = INTEGRATIONS().filter(item => (!item.feature || features.includes(item.feature))
    && (item.key !== 'vrbo' || vrboEnabled(env))).map((item): ConnectionRow => {
    const state = target(summary, item.key)
    const plan = item.entitlement ? planIncluding(item.entitlement) : STARTER_PLAN_ID
    const locked = item.entitlement && allowed[item.entitlement] !== true
    const status = locked ? undefined
      : item.key === 'google-maps' ? mapped ? 'success' : 'neutral'
        : state?.state === 'error' || state?.state === 'needs_review' ? 'error'
          : state && state.state !== 'disabled' && state.state !== 'not_connected' && state.state !== 'authorizing' ? 'success' : 'neutral'
    const description = locked ? `Included with ${planLabel(plan)}`
      : item.key === 'google-maps' ? maps.length ? `${mapped} of ${maps.length} ${maps.length === 1 ? 'location' : 'locations'} connected` : 'No locations yet'
        : item.key === 'vrbo' ? 'Manage listings'
        : state?.state === 'error' ? [state.name, 'Needs attention'].filter(Boolean).join(' · ')
          : state?.state === 'needs_review' ? 'Needs review'
            : state?.state === 'disabled' || state?.state === 'not_connected' ? 'Not connected'
              // A sign-in begun and not finished is not a connection yet.
              : state?.state === 'authorizing' ? 'Finish connecting' : state?.name ?? (state ? 'Connected' : 'Not connected')
    return {
      id: item.key, label: item.name, summary: description, status, group: item.group, plan, icon: item.logo,
      to: `${base}/${item.key}`, native: item.key === 'airbnb' || item.key === 'vrbo' ? `${item.key}-connections` : 'connection', query: { integration: item.key },
    }
  })
  if (features.includes('stays') && await roleAllows({ ...organization, permissions: { operations: ['update'] } })) {
    rows.push({
      id: 'hostaway-migration', label: 'Migrate from Hostaway', group: 'connection', plan: null,
      native: 'hostaway-migration', to: `${base}/hostaway-migration`, summary: 'Move existing stays and check blocked dates', icon: 'i-lucide-arrow-right-left',
    })
  }
  return rows
}

export async function readDashboardConnections(event: H3Event, orgSlug?: string) {
  const plan = prepareDashboardConnections()
  return { ...await plan.read(await readDashboardMemberResources(event, { slug: orgSlug ?? null }, plan.queries)), connectionFilters: planFilters(applicationLocale(event)) }
}

/** The connections, the plan that unlocks each and the modules that show them, as statements read under the viewer's membership. */
function prepareDashboardConnections() {
  const summary = prepareConnectionSummary({ sql: BATCH_VIEWER.organization })
  const plan = prepareOrganizationPlan({ sql: BATCH_VIEWER.organization })
  return { queries: [...summary.queries, plan.query, organizationFeaturesQuery({ sql: BATCH_VIEWER.organization })],
    async read(resources: MemberResources) {
      await assertOrganizationWideAccess(resources.db, memberAccessPrincipal(resources.organization, { env: resources.env }))
      const [subscription, featureRows] = resources.rows.slice(summary.queries.length)
      const integrations = summary.read(resources.rows.slice(0, summary.queries.length))
      const connections = await connectionRows(resources, integrations, { effective_plan: plan.read(subscription!, resources.organization.id),
        features: organizationFeaturesFromRow(featureRows!.results[0] as Parameters<typeof organizationFeaturesFromRow>[0]) })
      return { success: true as const, settings: { integrations }, connectionGroups, connections }
    } }
}

/** What the business is connected to, as one list document: the syncs, then the linked accounts, filtered by the plan that includes them. */
export function integrationsListPane(event: H3Event, slug: string, plan: string): MemberPane<CatalogScreenDocument> {
  const connectionsPlan = prepareDashboardConnections()
  return { slug, statements: connectionsPlan.queries, read: async resources => integrationsList(event, slug, plan, (await connectionsPlan.read(resources)).connections) }
}

function integrationsList(event: H3Event, slug: string, plan: string, connections: ConnectionRow[]): CatalogScreenDocument {
  if (!Object.hasOwn(PLAN_NAMES, plan)) throw new HTTPError({ statusCode: 400, message: `Unknown plan: ${plan}`, data: { code: 'INVALID_PLAN', field: 'plan' } })
  const locale = applicationLocale(event)
  const base = `/dashboard/${encodeURIComponent(slug)}/integrations`
  // A connection opened from a plan's tab keeps the tab: the list beside it reads the plan from the open page's query.
  const rows = connections.filter(row => row.plan === null || plan === 'all' || row.plan === plan)
    .map(({ plan: _plan, ...row }) => plan === 'all' || !row.to ? row : { ...row, to: `${row.to}${row.to.includes('?') ? '&' : '?'}${new URLSearchParams({ plan })}` })
  return {
    title: platformText(locale, 'cms.connections'), presentation: dashboardPresentation, fields: [], image_size: 48,
    intro: { rows: [{ id: 'about', label: platformText(locale, 'cms.connect_the_accounts_you_already_use_a_sync_keeps_both_sides_in') }] },
    groups: connectionGroups, rows, auto_open: rows[0]?.to,
    filter_label: platformText(locale, 'cms.plans'), active_filter: plan,
    filters: planFilters(locale).map(({ value, label }) => ({ value, label, to: value === 'all' ? base : `${base}?${new URLSearchParams({ plan: value })}`,
      document: { kind: 'catalog_screen' as const, endpoint: integrationsListEndpoint(slug, value) } })),
  }
}
