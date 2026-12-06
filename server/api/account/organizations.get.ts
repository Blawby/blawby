import { defineHandler, HTTPError } from 'nitro'
import { getQuery } from 'nitro/h3'
import { ACCOUNT_SCREEN_PATHS, ACCOUNT_SCREEN_PATTERNS, ACCOUNT_SETTINGS_DESTINATION, ACCOUNT_WORKSPACE_PICKER, accountAvailabilityPath, accountScreenReference, accountWorkspaceDeletionPath } from '~/shared/account-screen'
import { ACCOUNT_ACTIVITY_DESTINATION } from '~/shared/account-activity'
import { businessCalendarPatterns } from '~/shared/business-calendar'
import { calendarSettingsPatterns } from '~/shared/calendar-settings'
import { catalogFilterLink, catalogScreenPatterns } from '~/shared/catalog-screen'
import { automaticMessagesPattern, inboxScreenPattern, scheduledMessagesPattern } from '~/shared/inbox-screen'
import { personalAgendaFilters, workspaceAgendaFilters } from '~/server/utils/agenda-layout'
import { applicationLocale } from '~/server/utils/localization'
import { platformText } from '~/shared/platform-locales'
import { personalWorkspace } from '~/server/utils/workspace-description'
import { executeBatch, type BatchQuery } from '~/server/db'
import { prepareAccountWorkspaces } from '~/server/utils/account-workspaces'
import { cloudflareEnv, jsonResponse } from '~/server/utils/api-response'
import { roleAllows } from '~/server/utils/member-access'
import { dashboardSessionUserQuery, getAuthSession, type DashboardAuthRead } from '~/server/utils/auth'

/** The signed-in account's workspaces and their real document destinations. */
export default defineHandler(async event => {
  const env = cloudflareEnv(event)
  const locale = applicationLocale(event)
  const query = getQuery(event)
  const actions = query.view === 'workspaces'
  if (query.view !== undefined && !actions) throw new HTTPError({ statusCode: 400, message: 'Choose a valid workspace view', data: { code: 'INVALID_QUERY', field: 'view' } })
  const prepare = (user: string | BatchQuery) => prepareAccountWorkspaces(event, user, { activeOnly: query.onboarding_status === 'active', actions })
  let plan: ReturnType<typeof prepare> | undefined
  const document: DashboardAuthRead = { queries(token) { plan = prepare(dashboardSessionUserQuery(token)); return plan.queries } }
  const session = await getAuthSession(event, env, { document, forwardCookies: true, authoritative: true })
  if (!session || session.user.isAnonymous) throw new HTTPError({ statusCode: 401, statusMessage: 'Sign in to view your organizations' })
  plan ??= prepare(session.user.id)
  const result = await plan.read(document.results ?? await executeBatch(env.DB, plan.queries, { operation: 'Read account workspaces' }))
  const picker = { ...ACCOUNT_WORKSPACE_PICKER, label: platformText(locale, 'cms_metadata.account.organizations'), document: accountScreenReference(ACCOUNT_WORKSPACE_PICKER.to) }
  const availability = await Promise.all(result.organizations.map(organization => roleAllows({
    organizationId: organization.id, role: organization.role, permissions: { scheduling: ['own'] },
  })))
  return jsonResponse({
    ...result, personal_workspace: personalWorkspace(locale), workspace_picker: picker,
    account_activity: { ...ACCOUNT_ACTIVITY_DESTINATION, document: accountScreenReference(ACCOUNT_ACTIVITY_DESTINATION.to) },
    account_settings: { ...ACCOUNT_SETTINGS_DESTINATION, label: platformText(locale, 'cms_metadata.menu.account'), document: accountScreenReference(ACCOUNT_SETTINGS_DESTINATION.to) },
    screen_document_patterns: [...ACCOUNT_SCREEN_PATTERNS, ...result.organizations.flatMap(org => [...calendarSettingsPatterns(org.slug), ...businessCalendarPatterns(org.slug)]), inboxScreenPattern(null), ...result.organizations.flatMap(org => [inboxScreenPattern(org.slug), automaticMessagesPattern(org.slug), scheduledMessagesPattern(org.slug)]),
      ...result.organizations.flatMap(org => org.catalog_access !== 'none' ? catalogScreenPatterns(org.slug, org.catalog_access === 'products') : [])],
    screen_documents: [
      ...personalAgendaFilters(locale).slice(1).map(({to, document}) => ({to, document})),
      ...ACCOUNT_SCREEN_PATHS.map(to => ({ to, document: accountScreenReference(to) })),
      { to: '/dashboard/select-organization', document: picker.document },
      ...result.organizations.flatMap((org, index) => {
        const to = accountWorkspaceDeletionPath(org.id)
        const profile = accountAvailabilityPath(org.id)
        return [
          ...(org.vertical === 'lodging' && org.catalog_access === 'products' ? [catalogFilterLink(org.slug, 'stay')] : []),
          ...(availability[index] ? [{ to: profile, document: accountScreenReference(profile) }] : []),
          ...(org.can_delete ? [{ to, document: accountScreenReference(to) }] : []),
          ...workspaceAgendaFilters(org.slug, locale).slice(1).map(({ to, document }) => ({ to, document })),
        ]
      }),
    ],
  }, { headers: { 'cache-control': 'private, no-store' } })
})
