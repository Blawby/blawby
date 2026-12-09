import type { H3Event } from 'nitro'
import { teamMembersFrom } from '~/server/domain/team-messages'
import type { MemberPane } from '~/server/utils/dashboard-context'
import { applicationLocale } from '~/server/utils/localization'
import { BATCH_VIEWER, memberAccessPrincipal, organizationMembersFrom, organizationMembersQuery, roleAllows } from '~/server/utils/member-access'
import { isOrganizationWideRole } from '~/utils/organization-access'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'

/**
 * The form that starts a team conversation: who from the team to include and, for two or more, an optional name.
 * A conversation about one stay or one location carries it, and starts with the people who run the workspace chosen.
 */
export function teamConversationPane(event: H3Event, slug: string, about: { booking_id?: string; location_id?: string } = {}): MemberPane<CatalogScreenDocument> {
  return { slug, statements: [organizationMembersQuery({ query: BATCH_VIEWER.organization, params: [] })], read: async ({ env, organization, session, rows }) => {
    const access = memberAccessPrincipal(organization, { env, event })
    const members = teamMembersFrom(organizationMembersFrom(rows[0]!))
    const canInvite = await roleAllows({ ...access, permissions: { members: ['invite'] } })
    const t = (key: string) => platformText(applicationLocale(event), `cms.${key}`)
    const base = `/dashboard/${encodeURIComponent(organization.slug)}`
    const teammates = members.filter(member => member.id !== session.user.id)
    const subject = about.booking_id ? { booking_id: about.booking_id } : about.location_id ? { location_id: about.location_id } : null
    const common = { title: t('message_your_team'), presentation: dashboardPresentation }
    if (!teammates.length) {
      return { ...common, fields: [], groups: [{ id: 'team', label: '' }],
        rows: [{ id: 'alone', label: t('you_re_the_only_person_on_this_team'), group: 'team' },
          canInvite ? { id: 'invite', label: t('invite_a_teammate'), group: 'team', to: `${base}/team/invite` } : { id: 'ask', label: t('ask_the_business_owner_to_invite_a_teammate'), group: 'team' }] }
    }
    return {
      ...common, lead: t('start_a_conversation_with_someone_already_on_your_team_guest_messages_appear'), rows: [], save_label: t('start'), cancel_label: t('cancel'),
      fields: [
        { key: 'member_user_ids', label: t('message_your_team'), kind: 'tags', value: '', values: subject ? teammates.filter(member => isOrganizationWideRole(member.role)).map(member => member.id) : [], placeholder: t('search_teammates'),
          choices: teammates.map(member => ({ value: member.id, label: member.name, description: member.email, image: member.image })) },
        { key: 'name', label: t('conversation_name'), kind: 'text', value: '', optional: true, omit_empty: true, trim: true, placeholder: t('optional'), max_length: 100 },
      ],
      commit: { kind: 'submit_request', path: '/api/dashboard/team/threads', method: 'POST', ...subject ? { base: subject } : {}, idempotency_key: 'idempotency_key', id_key: 'conversation_id', return_to: `${base}/messages/{id}?kind=team` },
      back_to: `${base}/messages`,
    }
  } }
}
