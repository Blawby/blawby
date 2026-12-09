import { HTTPError, type H3Event } from 'nitro'
import { listTeamMembers } from '~/server/domain/team-messages'
import { getStay, stayAccessFor } from '~/server/domain/stays'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { applicationLocale } from '~/server/utils/localization'
import { BATCH_VIEWER, locationAccessSql, memberAccessPrincipal, roleAllows } from '~/server/utils/member-access'
import { isOrganizationWideRole } from '~/utils/organization-access'
import { formatCalendarRange } from '~/utils/timezone'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'

/**
 * The form that starts a team conversation: who from the team to include and, for two or more, an optional name.
 * A conversation about one stay or one location carries it, says which, and starts with the people who run the workspace chosen;
 * it has no name, because only a group the team starts by hand has one.
 */
export async function readTeamConversationScreen(event: H3Event, slug: string, about: { booking_id?: string; location_id?: string } = {}): Promise<CatalogScreenDocument> {
  const { env, organization, session, rows } = await readDashboardMemberResources(event, { slug }, about.location_id ? [{
    query: `SELECT bl.title FROM business_locations bl WHERE bl.organization_id = ${BATCH_VIEWER.organization} AND bl.id = ? AND ${locationAccessSql(BATCH_VIEWER, 'bl')}`,
    params: [about.location_id],
  }] : [])
  const access = memberAccessPrincipal(organization, { env, event })
  const [members, canInvite, stay] = await Promise.all([listTeamMembers(env, access), roleAllows({ ...access, permissions: { members: ['invite'] } }),
    about.booking_id ? stayAccessFor(access).then(stayAccess => getStay(env.DB, stayAccess, about.booking_id!)) : null])
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string>) => platformText(locale, `cms.${key}`, values)
  const location = about.location_id ? rows[0]!.results[0] as { title: string } | undefined : undefined
  if (about.location_id && !location) throw new HTTPError({ statusCode: 404, message: 'That conversation location is not available in this workspace', data: { code: 'LOCATION_NOT_FOUND', field: 'location_id' } })
  const base = `/dashboard/${encodeURIComponent(organization.slug)}`
  const teammates = members.filter(member => member.id !== session.user.id)
  const subject = about.booking_id ? { booking_id: about.booking_id } : about.location_id ? { location_id: about.location_id } : null
  const topic = location ? location.title : stay ? formatCalendarRange(stay.check_in_date, stay.check_out_date, locale) : null
  const aboutRow = topic ? [{ id: 'about', label: t('about_value_1', { value_1: topic }), group: 'about' }] : []
  const common = { title: t('message_your_team'), presentation: dashboardPresentation,
    lead: t('start_a_conversation_with_someone_already_on_your_team_guest_messages_appear') }
  if (!teammates.length) {
    return { ...common, fields: [], groups: [{ id: 'team', label: '' }, { id: 'about', label: '' }],
      empty_group: 'members', empty_title: t('you_re_the_only_person_on_this_team'), empty_illustration: '/images/empty-states/team.webp', empty_image_size: 112,
      rows: [canInvite ? { id: 'invite', label: t('invite_a_teammate'), group: 'team', to: `${base}/team/invite` } : { id: 'ask', label: t('ask_the_business_owner_to_invite_a_teammate'), group: 'team' },
        ...aboutRow] }
  }
  return {
    ...common, rows: aboutRow, groups: [{ id: 'about', label: '' }], save_label: t('start'), cancel_label: t('cancel'),
    fields: [
      { key: 'member_user_ids', label: t('message_your_team'), kind: 'tags', value: '', values: subject ? teammates.filter(member => isOrganizationWideRole(member.role)).map(member => member.id) : [], placeholder: t('search_teammates'),
        choices: teammates.map(member => ({ value: member.id, label: member.name, description: member.email, image: member.image })) },
      ...subject || teammates.length < 2 ? [] : [{ key: 'name', label: t('conversation_name'), kind: 'text' as const, value: '', optional: true, omit_empty: true as const, trim: true as const, placeholder: t('optional'), max_length: 100 }],
    ],
    commit: { kind: 'submit_request', path: '/api/dashboard/team/threads', method: 'POST', ...subject ? { base: subject } : {}, idempotency_key: 'idempotency_key', id_key: 'conversation_id', return_to: `${base}/messages/{id}?kind=team` },
    back_to: `${base}/messages`,
  }
}
