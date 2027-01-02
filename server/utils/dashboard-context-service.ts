import type { H3Event } from 'nitro'
import { dashboardOrgQueryParam, readDashboardMemberResources, prepareDashboardLocations, type DashboardOrganizationRow, type MemberResources } from '~/server/utils/dashboard-context'
import { HTTPError } from 'nitro'
import { placesPresenceSql } from '~/server/domain/places'
import { homeCalendarMemberJoin } from '~/server/domain/stays'
import { roleMatchesSql, rolesAllowing, workspaceCalendarRoles } from '~/utils/organization-access'
import type { CalendarCapabilities } from '~/shared/calendar-capabilities'
import { calendarPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { executeBatch, type BatchQuery } from '~/server/db'
import { prepareOrganizationPlan } from '~/server/utils/billing-access'
import { organizationFeaturesFromRow, organizationFeaturesQuery } from '~/server/utils/cms-capabilities'
import { recordRequestPhase } from '~/server/utils/request-metrics'
import { prepareTodayWork } from '~/server/domain/tasks'
import { oncePerRequest, requestNow } from '~/server/utils/request-scope'
import { hasUnreadQuery, presentHasUnread } from '~/server/domain/guest-threads/repository'
import { applicationLocale } from '~/server/utils/localization'
import { describeWorkspace, readPersonalWorkspace, workspaceAppearance, type WorkspaceDescription } from '~/server/utils/workspace-description'
import { BATCH_VIEWER } from '~/server/utils/member-access'

/** A workspace the account belongs to, with its mark (`logo` placement) for the switcher (null when it has none) and what it is, for the shell's tabs. */
/** `has_today_work`: this person has work there overdue or due today, the dot on its Today tab. */
export interface DashboardWorkspaceLink { id: string; name: string; slug: string; image_url: string | null; has_today_work: boolean; workspace: WorkspaceDescription }

/** Calendar presentation tokens with localized title and settings label. */
export function localizedCalendarPresentation(locale: string) {
  return {
    ...calendarPresentation,
    title: platformText(locale, 'cms.all_homes'),
    settings_label: platformText(locale, 'cms.calendar_settings'),
  }
}

/** Calendar applicability is read from the same accessible homes and sessions as its views. */
export function prepareCalendarCapabilities(organization: BatchQuery, userId: string | { sql: string }, locale: string | (() => string)) {
  const user = typeof userId === 'string' ? { sql: '?', params: [userId] } : { ...userId, params: [] }
  const places = placesPresenceSql('workspace.id', 'membership')
  const manages = roleMatchesSql('membership.role', rolesAllowing({ operations: ['update'] }))
  const opens = roleMatchesSql('membership.role', workspaceCalendarRoles)
  const catalog = roleMatchesSql('membership.role', [...rolesAllowing({ products: ['read'] }), ...rolesAllowing({ products: ['assigned'] })])
  const held = homeCalendarMemberJoin('home', 'membership.id', 'membership.role')
  const hasHomes = `EXISTS (SELECT 1 FROM product_stay_configs home ${held.join}
    WHERE home.organization_id = workspace.id AND (${manages} OR ${held.sql}))`
  const defaultsToHomes = `(${opens} AND (${hasHomes} OR (workspace.vertical = 'lodging' AND ${manages})))`
  const scope = `FROM organization workspace JOIN member membership ON membership.organizationId = workspace.id AND membership.userId = ${user.sql}
    WHERE workspace.id = ${organization.query}`
  const scopeParams = [...user.params, ...organization.params ?? []]
  const query: BatchQuery = { query: `SELECT json_object('can_open', ${opens}, 'manages', ${manages},
      'lodging', workspace.vertical = 'lodging', 'reads_catalog', ${catalog},
      'has_homes', ${hasHomes}, 'has_offerings', ${places.offerings}, 'has_locations', ${places.locations}) AS calendar_json
    ${scope}`, params: scopeParams }
  const homesDefault: BatchQuery = { query: `SELECT 1 ${scope} AND ${defaultsToHomes}`, params: scopeParams }
  return { query, homesDefault, read(result: D1Result) { return decode((result.results[0] as { calendar_json: string } | undefined)?.calendar_json) },
    decode, readDefaultMode(json: unknown) { return defaultMode(readRow(json)) } }

  function readRow(json: unknown) {
    if (typeof json !== 'string') throw new HTTPError({ statusCode: 404, message: 'Calendar workspace not found', data: { code: 'ORGANIZATION_NOT_FOUND', field: 'calendar' } })
    return JSON.parse(json) as { can_open: number; manages: number; lodging: number; reads_catalog: number; has_homes: number; has_offerings: number; has_locations: number }
  }

  function defaultMode(row: ReturnType<typeof readRow>): CalendarCapabilities['default_mode'] {
    if (row.can_open !== 1) return null
    return row.has_homes === 1 || (row.lodging === 1 && row.manages === 1) ? 'all_homes' : 'bookings'
  }

  function decode(json: unknown): CalendarCapabilities {
    const row = readRow(json)
    const default_mode = defaultMode(row)
    const modes: CalendarCapabilities['modes'] = []
    if (default_mode) {
      const language = typeof locale === 'string' ? locale : locale()
      const text = (key: string) => platformText(language, key)
      modes.push({ id: 'bookings', label: text('cms_metadata.stay.bookings'), symbol: 'calendar', search_prompt: text('cms.search_bookings') })
      if (row.reads_catalog === 1 && row.has_offerings === 1) modes.push({ id: 'availability', label: text('cms.availability'), symbol: 'calendar.badge.clock', search_prompt: text('cms.search_bookings') })
      if (default_mode === 'all_homes') modes.push(
        { id: 'all_homes', label: text('cms.all_homes'), symbol: 'calendar.day.timeline.leading', search_prompt: text('cms.search_listings') },
        { id: 'homes', label: text('cms.homes'), symbol: 'list.bullet', search_prompt: text('cms.search_homes_or_bookings') },
      )
    }
    return { modes, default_mode,
      can_create_stay: row.manages === 1 && row.has_homes === 1, has_homes: row.has_homes === 1, has_places: row.has_locations === 1 || row.has_offerings === 1 }
  }
}

export function readDashboardWorkspaceAccess(
  event: H3Event,
  { db, organization }: Pick<MemberResources, 'db' | 'env' | 'organization'>,
  full: boolean,
  preloaded?: Awaited<ReturnType<ReturnType<typeof prepareDashboardWorkspaceAccess>['read']>>,
) {
  return oncePerRequest(event, `dashboard-workspace-access:${organization.id}:${full}`, async () => {
    if (preloaded) return preloaded
    const plan = prepareDashboardWorkspaceAccess(organization.id, organization.userId, full, applicationLocale(event), requestNow(event))
    return plan.read(await executeBatch(db, plan.queries, { operation: 'Read dashboard workspace access' }), organization.id)
  })
}

/** An organization's `logo` placement as `mediaStillUrl` reads it: an image's file, a video's still. */
const ORGANIZATION_LOGO_URL_SQL = `(SELECT NULLIF(CASE ma.kind WHEN 'image' THEN ma.public_url WHEN 'video' THEN ma.thumbnail_url END, '')
  FROM media_placements mp JOIN media_assets ma ON ma.id = mp.asset_id AND ma.organization_id = mp.organization_id AND ma.status = 'active'
  WHERE mp.organization_id = o.id AND mp.owner_type = 'organization' AND mp.owner_id = o.id AND mp.slot = 'logo' AND mp.status = 'active'
  ORDER BY mp.sort_order LIMIT 1)`

/**
 * What the shell draws for a workspace: the Messages and Today dots, the workspace switcher and the Calendar tab's view. `full` adds what only
 * `/api/dashboard/context` answers with: the plan, the features and the locations with their pictures.
 */
export function prepareDashboardWorkspaceAccess(organizationId: string | { sql: string }, userId: string | { sql: string }, full: boolean, locale: string | (() => string), now: Date) {
  const user = typeof userId === 'string' ? '?' : userId.sql
  const plan = full ? prepareOrganizationPlan(organizationId) : null
  const locations = full ? prepareDashboardLocations(organizationId, undefined, false, true) : null
  const capabilities = prepareCalendarCapabilities({ query: 'o.id', params: [] }, { sql: 'm.userId' }, locale)
  const work = prepareTodayWork({ query: `worker.userId = ${user}`, params: typeof userId === 'string' ? [userId] : [] }, now)
  return {
    queries: [
      hasUnreadQuery(organizationId, userId, now),
      // Each workspace's mark is its `logo` placement, read here so the switcher shows it beside the name.
      { query: `SELECT o.id, o.name, o.slug, o.vertical, m.role, ${ORGANIZATION_LOGO_URL_SQL} AS image_url,
          (${capabilities.query.query}) AS calendar_json FROM member m JOIN organization o ON o.id = m.organizationId
        WHERE m.userId = ${user} ORDER BY o.name, o.id`, params: typeof userId === 'string' ? [userId] : [] },
      work.query,
      ...(plan && locations ? [plan.query, organizationFeaturesQuery(organizationId), ...locations.queries] : []),
    ],
    read([unread, workspaceRows, workRows, subscription, featureRows, ...locationRows]: D1Result[], resolvedId: string, personal?: WorkspaceDescription) {
      const language = typeof locale === 'string' ? locale : locale()
      const working = work.read(workRows!)
      const rows = workspaceRows!.results as Array<Omit<DashboardWorkspaceLink, 'workspace' | 'has_today_work'> & { vertical: string | null; role: string; calendar_json: string }>
      const active = rows.find(row => row.id === resolvedId)
      const calendar = capabilities.decode(active?.calendar_json)
      const appearance = personal ?? workspaceAppearance(language)
      const workspace = describeWorkspace(active!, language, calendar.default_mode, appearance)
      return {
        calendar,
        workspace,
        has_unread: presentHasUnread(unread!),
        workspaces: rows.map(({ vertical, role, calendar_json, ...link }): DashboardWorkspaceLink => ({
          ...link, has_today_work: working.has(link.id),
          workspace: link.id === resolvedId ? workspace : describeWorkspace({ name: link.name, slug: link.slug, vertical, role }, language, capabilities.readDefaultMode(calendar_json), appearance),
        })),
        full: plan && locations ? {
          effective_plan: plan.read(subscription!, resolvedId),
          features: organizationFeaturesFromRow(featureRows!.results[0] as Parameters<typeof organizationFeaturesFromRow>[0]),
          ...locations.read(locationRows, resolvedId),
        } : null,
      }
    },
  }
}

export async function loadDashboardContext(
  event: H3Event,
  scope: { orgSlug: string | null } = { orgSlug: dashboardOrgQueryParam(event) },
  full = false,
) {
  const contextStartedAt = performance.now()
  // Resolve the language when presenting an authorized workspace, after session and membership errors.
  const plan = full ? prepareDashboardWorkspaceAccess({ sql: BATCH_VIEWER.organization }, { sql: BATCH_VIEWER.user },
    full, () => applicationLocale(event), requestNow(event)) : null
  const context = await readDashboardMemberResources(event, { slug: scope.orgSlug }, plan?.queries)
  const { organization } = context
  recordRequestPhase(event, 'context', contextStartedAt)

  const resourcesStartedAt = performance.now()
  const access = plan ? plan.read(context.rows, organization.id) : await readDashboardWorkspaceAccess(event, context, full)
  recordRequestPhase(event, 'resources', resourcesStartedAt)
  return presentDashboardContext(organization, access, await readPersonalWorkspace(event))
}

/** A dashboard page carries what its shell draws; `/api/dashboard/context` adds the plan, features, media and locations. */
export function presentDashboardContext(
  organization: DashboardOrganizationRow,
  { calendar, workspace, has_unread, workspaces, full }: Awaited<ReturnType<typeof readDashboardWorkspaceAccess>>,
  personal: WorkspaceDescription,
) {
  const { memberId, ...business } = organization
  return {
    success: true as const,
    personal_workspace: personal,
    organization: { ...business, ...full && { effective_plan: full.effective_plan, media: full.media, features: full.features }, calendar,
      workspace, member_id: memberId },
    ...full && { locations: full.locations },
    has_unread,
    workspaces,
  }
}
