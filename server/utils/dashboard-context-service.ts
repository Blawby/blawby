import type { H3Event } from 'nitro'
import { dashboardOrgQueryParam, readDashboardMemberResources, prepareDashboardLocations, type DashboardOrganizationRow, type MemberResources } from '~/server/utils/dashboard-context'
import { HTTPError } from 'nitro'
import { placesPresenceSql } from '~/server/domain/places'
import { stayHomeMemberScope } from '~/server/domain/stays'
import { roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import type { CalendarCapabilities } from '~/shared/calendar-capabilities'
import { calendarPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { executeBatch, type BatchQuery } from '~/server/db'
import { prepareOrganizationPlan } from '~/server/utils/billing-access'
import { organizationFeaturesFromRow, organizationFeaturesQuery } from '~/server/utils/cms-capabilities'
import { recordRequestPhase } from '~/server/utils/request-metrics'
import { oncePerRequest, requestNow } from '~/server/utils/request-scope'
import { hasUnreadQuery, presentHasUnread } from '~/server/domain/guest-threads/repository'
import type { WorkspaceDescription } from '~/utils/workspace-description'
import { applicationLocale } from '~/server/utils/localization'
import { describeWorkspace, personalWorkspace } from '~/server/utils/workspace-description'

/** A workspace the account belongs to, with its mark (`logo` placement) for the switcher (null when it has none) and what it is, for the shell's tabs. */
export interface DashboardWorkspaceLink { id: string; name: string; slug: string; image_url: string | null; workspace: WorkspaceDescription }

/** Calendar presentation tokens with localized title and settings label. */
export function localizedCalendarPresentation(locale: string) {
  return {
    ...calendarPresentation,
    title: platformText(locale, 'cms.all_homes'),
    settings_label: platformText(locale, 'cms.calendar_settings'),
  }
}

/** Calendar applicability is read from the same accessible homes and sessions as its views. */
export function prepareCalendarCapabilities(organization: BatchQuery, userId: string | { sql: string }, locale: string) {
  const user = typeof userId === 'string' ? { sql: '?', params: [userId] } : { ...userId, params: [] }
  const places = placesPresenceSql('workspace.id', 'membership')
  const manages = roleMatchesSql('membership.role', rolesAllowing({ operations: ['update'] }))
  const opens = roleMatchesSql('membership.role', [...rolesAllowing({ operations: ['update'] }), ...rolesAllowing({ operations: ['assigned'] }), ...rolesAllowing({ operations: ['listing_calendar'] })])
  const catalog = roleMatchesSql('membership.role', [...rolesAllowing({ products: ['read'] }), ...rolesAllowing({ products: ['assigned'] })])
  const hasHomes = `EXISTS (SELECT 1 FROM product_stay_configs home WHERE home.organization_id = workspace.id
    AND (${manages} OR ${stayHomeMemberScope('home', 'membership.id', 'membership.role')}))`
  const defaultsToHomes = `(${opens} AND (${hasHomes} OR (workspace.vertical = 'lodging' AND ${manages})))`
  const scope = `FROM organization workspace JOIN member membership ON membership.organizationId = workspace.id AND membership.userId = ${user.sql}
    WHERE workspace.id = ${organization.query}`
  const scopeParams = [...user.params, ...organization.params ?? []]
  const query: BatchQuery = { query: `SELECT json_object('can_open', ${opens}, 'manages', ${manages},
      'has_homes', ${hasHomes}, 'defaults_to_homes', ${defaultsToHomes},
      'has_sessions', (${catalog} AND ${places.offerings}), 'has_places', (${places.locations} OR ${places.offerings})) AS calendar_json
    ${scope}`, params: scopeParams }
  const homesDefault: BatchQuery = { query: `SELECT 1 ${scope} AND ${defaultsToHomes}`, params: scopeParams }
  return { query, homesDefault, read(result: D1Result) { return decode((result.results[0] as { calendar_json: string } | undefined)?.calendar_json) }, decode }

  function decode(json: unknown): CalendarCapabilities {
    if (typeof json !== 'string') throw new HTTPError({ statusCode: 404, message: 'Calendar workspace not found', data: { code: 'ORGANIZATION_NOT_FOUND', field: 'calendar' } })
    const row = JSON.parse(json) as { can_open: number; manages: number; defaults_to_homes: number; has_homes: number; has_sessions: number; has_places: number }
    const modes: CalendarCapabilities['modes'] = []
    if (row.can_open === 1) {
      const text = (key: string) => platformText(locale, key)
      modes.push({ id: 'bookings', label: text('cms_metadata.stay.bookings'), symbol: 'calendar', search_prompt: text('cms.search_bookings') })
      if (row.has_sessions === 1) modes.push({ id: 'availability', label: text('cms.availability'), symbol: 'calendar.badge.clock', search_prompt: text('cms.search_bookings') })
      if (row.defaults_to_homes === 1) modes.push(
        { id: 'all_homes', label: text('cms.all_homes'), symbol: 'calendar.day.timeline.leading', search_prompt: text('cms.search_listings') },
        { id: 'homes', label: text('cms.homes'), symbol: 'list.bullet', search_prompt: text('cms.search_homes_or_bookings') },
      )
    }
    return { modes, default_mode: modes.some(mode => mode.id === 'all_homes') ? 'all_homes' : modes.length ? 'bookings' : null,
      can_create_stay: row.manages === 1 && row.has_homes === 1, has_homes: row.has_homes === 1, has_places: row.has_places === 1 }
  }
}

export function readDashboardWorkspaceAccess(
  event: H3Event,
  { db, organization }: Pick<MemberResources, 'db' | 'env' | 'organization'>,
  includeLocations = Boolean(event.context.dashboardDocumentProvider),
  preloaded?: Awaited<ReturnType<ReturnType<typeof prepareDashboardWorkspaceAccess>['read']>>,
) {
  return oncePerRequest(event, `dashboard-workspace-access:${organization.id}:${includeLocations}`, async () => {
    if (preloaded) return preloaded
    const plan = prepareDashboardWorkspaceAccess(organization.id, organization.userId, includeLocations, applicationLocale(event), requestNow(event))
    return plan.read(await executeBatch(db, plan.queries, { operation: 'Read dashboard workspace access' }), organization.id)
  })
}

/** An organization's `logo` placement as `mediaStillUrl` reads it: an image's file, a video's still. */
const ORGANIZATION_LOGO_URL_SQL = `(SELECT NULLIF(CASE ma.kind WHEN 'image' THEN ma.public_url WHEN 'video' THEN ma.thumbnail_url END, '')
  FROM media_placements mp JOIN media_assets ma ON ma.id = mp.asset_id AND ma.organization_id = mp.organization_id AND ma.status = 'active'
  WHERE mp.organization_id = o.id AND mp.owner_type = 'organization' AND mp.owner_id = o.id AND mp.slot = 'logo' AND mp.status = 'active'
  ORDER BY mp.sort_order LIMIT 1)`

export function prepareDashboardWorkspaceAccess(organizationId: string | { sql: string }, userId: string | { sql: string }, includeLocations: boolean, locale: string, now: Date) {
  const plan = prepareOrganizationPlan(organizationId)
  const user = typeof userId === 'string' ? '?' : userId.sql
  const calendar = prepareCalendarCapabilities({ query: typeof organizationId === 'string' ? '?' : organizationId.sql, params: typeof organizationId === 'string' ? [organizationId] : [] }, userId, locale)
  const locations = includeLocations ? prepareDashboardLocations(organizationId, undefined, false, true) : null
  // Each workspace's Calendar tab opens the view its calendar defaults to, so the tab reads that view alone.
  const listed = prepareCalendarCapabilities({ query: 'o.id', params: [] }, { sql: 'm.userId' }, locale)
  return {
    queries: [
      plan.query,
      organizationFeaturesQuery(organizationId),
      ...(locations ? [
        hasUnreadQuery(organizationId, userId, now),
        // Each workspace's mark is its `logo` placement, read here so the switcher shows it beside the name.
        { query: `SELECT o.id, o.name, o.slug, o.vertical, m.role, ${ORGANIZATION_LOGO_URL_SQL} AS image_url,
            (${listed.query.query}) AS calendar_json FROM member m JOIN organization o ON o.id = m.organizationId
          WHERE m.userId = ${user} ORDER BY o.name, o.id`, params: typeof userId === 'string' ? [userId] : [] },
        ...locations.queries,
      ] : []),
      calendar.query,
    ],
    read(results: D1Result[], resolvedId: string) {
      const [subscription, featureRows, unread, workspaces, ...locationRows] = results.slice(0, -1)
      return {
        calendar: calendar.read(results.at(-1)!),
        effective_plan: plan.read(subscription!, resolvedId),
        features: organizationFeaturesFromRow(featureRows!.results[0] as Parameters<typeof organizationFeaturesFromRow>[0]),
        locationData: locations?.read(locationRows, resolvedId),
        has_unread: locations ? presentHasUnread(unread) : undefined,
        workspaces: (workspaces?.results as Array<Omit<DashboardWorkspaceLink, 'workspace'> & { vertical: string; role: string; calendar_json: string }> | undefined)
          ?.map(({ vertical, role, calendar_json, ...link }): DashboardWorkspaceLink => ({ ...link,
            workspace: describeWorkspace({ name: link.name, slug: link.slug, vertical, role }, locale, listed.decode(calendar_json).default_mode) })),
      }
    },
  }
}

// The scope is the route's `org` query param. No organization is a 400 and one
// this session cannot see is a 404 (getDashboardContext). Neither is a payload
// with nulls in it: the dashboard rendered that payload as "not found" on the
// client while the server had logged a 200.
//
// There is no second `site` scope beside the organization any more, so there is
// no switcher to draw and no list to load: the organization is the tenant.
export async function loadDashboardContext(
  event: H3Event,
  scope: { orgSlug: string | null } = { orgSlug: dashboardOrgQueryParam(event) },
) {
  const contextStartedAt = performance.now()
  const context = await readDashboardMemberResources(event, { slug: scope.orgSlug })
  const { organization } = context
  recordRequestPhase(event, 'context', contextStartedAt)

  const resourcesStartedAt = performance.now()
  const access = await readDashboardWorkspaceAccess(event, context, true)
  recordRequestPhase(event, 'resources', resourcesStartedAt)
  return presentDashboardContext(organization, access, applicationLocale(event))
}

export function presentDashboardContext(
  organization: DashboardOrganizationRow,
  { effective_plan, features, calendar, locationData, has_unread, workspaces }: Awaited<ReturnType<typeof readDashboardWorkspaceAccess>>,
  locale: string,
) {
  const { locations, media } = locationData!
  const { memberId, ...business } = organization
  return {
    success: true as const,
    personal_workspace: personalWorkspace(locale),
    organization: { ...business, effective_plan, media, features, calendar, workspace: describeWorkspace(business, locale, calendar.default_mode), member_id: memberId },
    locations,
    has_unread,
    workspaces,
  }
}
