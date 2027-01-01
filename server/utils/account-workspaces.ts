import type { H3Event } from 'nitro'
import type { BatchQuery } from '~/server/db'
import { WEBSITE_ONBOARDING_CREATE_ACTION, WEBSITE_ONBOARDING_RESUME_ACTION } from '~/shared/onboarding-flow'
import { mediaStillUrl } from '~/shared/media-placement-contract'
import { workspaceOperationsRoles } from '~/utils/organization-access'
import { catalogAccess, describeWorkspace } from '~/server/utils/workspace-description'
import { prepareCalendarCapabilities } from './dashboard-context-service'
import { groupMediaPlacements, mediaPlacementsQuery } from './media-asset-manager'
import { roleAllows, withViewer } from './member-access'
import { applicationLocale } from './localization'
import { requestNow } from './request-scope'
import { prepareTodayWork } from '~/server/domain/tasks'
import { prepareUnreadMailboxes } from '~/server/domain/guest-threads/repository'
import { prepareActiveOnboardingDraft } from './onboarding-drafts'

const operationsRoles = new Set<string>(workspaceOperationsRoles)

export function prepareAccountWorkspaces(event: H3Event, user: string | BatchQuery, options: { activeOnly: boolean; actions: boolean; unread?: boolean }) {
  const locale = applicationLocale(event)
  const member = typeof user === 'string' ? { query: '?', params: [user] } : user
  const draft = options.actions ? prepareActiveOnboardingDraft(user) : undefined
  const calendar = prepareCalendarCapabilities({ query: 'o.id', params: [] }, { sql: 'm.userId' }, locale)
  const predicate = `m.userId=${member.query} AND (? = 0 OR o.onboarding_status = ?)`
  const params = [...member.params ?? [], Number(options.activeOnly), 'active']
  const work = prepareTodayWork({ query: `worker.userId = ${member.query}`, params: member.params }, requestNow(event))
  // Which of the reader's mailboxes hold something unread, for a shell that draws its Messages dot from this read.
  const mailboxes = options.unread ? prepareUnreadMailboxes(requestNow(event)) : undefined
  const viewer = { query: `SELECT (${member.query}) AS user_id`, params: member.params }
  return {
    queries: [
      work.query,
      { query: `SELECT o.id,o.slug,o.name,o.vertical,o.default_currency,m.id AS member_id,m.role, (${calendar.query.query}) AS calendar_json
        FROM member m JOIN organization o ON o.id=m.organizationId WHERE ${predicate} ORDER BY o.name`, params: [...calendar.query.params ?? [], ...params] },
      mediaPlacementsQuery({ organizationId: { sql: 'mp.owner_id' }, ownerType: 'organization',
        owners: { sql: `SELECT o.id FROM member m JOIN organization o ON o.id=m.organizationId WHERE ${predicate}`, params }, slot: ['favicon', 'logo'] }),
      ...(draft ? [draft.query] : []),
      ...(mailboxes?.queries.map(query => withViewer(viewer, query)) ?? []),
    ],
    async read([workRows, members, media, ...others]: D1Result[]) {
      const pendingDraft = draft && others.shift()
      const rows = members!.results as Array<{ id: string; slug: string; name: string; vertical: string; default_currency: string; member_id: string; role: string; calendar_json: string }>
      const working = work.read(workRows!)
      const logos = groupMediaPlacements(media!.results)
      const organizations = await Promise.all(rows.map(async ({ calendar_json, ...row }) => {
        const capabilities = calendar.decode(calendar_json)
        return {
          ...row, has_today_work: working.has(row.id),
          workspace: describeWorkspace(row, locale, capabilities.default_mode),
          catalog_access: catalogAccess(row.role),
          operations_access: row.role.split(',').some(role => operationsRoles.has(role.trim())),
          ...(options.actions ? { can_delete: await roleAllows({ organizationId: row.id, role: row.role, permissions: { organization: ['delete'] } }) } : {}),
          calendar: capabilities,
          image_url: mediaStillUrl(logos.get(row.id)?.[0]) ?? null,
        }
      }))
      const website_setup_action = draft
        ? draft.read(pendingDraft!)
          ? { ...WEBSITE_ONBOARDING_RESUME_ACTION, kind: 'resume' as const }
          : { ...WEBSITE_ONBOARDING_CREATE_ACTION, kind: 'create' as const }
        : undefined
      return { organizations, ...(website_setup_action ? { website_setup_action } : {}), ...(mailboxes ? { unread: mailboxes.read(others) } : {}) }
    },
  }
}
