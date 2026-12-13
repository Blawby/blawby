import { HTTPError, type H3Event } from 'nitro'
import { teamMembersFrom } from '~/server/domain/team-messages'
import { bookingDay } from '~/server/domain/requests'
import { stayHomeMemberScope } from '~/server/domain/stays'
import type { MemberPane, MemberResources } from '~/server/utils/dashboard-context'
import { applicationLocale } from '~/server/utils/localization'
import { BATCH_VIEWER, locationAccessSql, memberAccessPrincipal, organizationMembersFrom, organizationMembersQuery, roleAllows } from '~/server/utils/member-access'
import { isOrganizationWideRole, roleMatchesSql, rolesAllowing } from '~/utils/organization-access'
import { formatCalendarRange } from '~/utils/timezone'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import type { CatalogScreenDocument } from '~/shared/catalog-screen'

/**
 * The form that starts a team conversation: who from the team to include and, for two or more, an optional name.
 * A conversation about one stay or one location carries it, says which, and starts with the people who run the workspace chosen;
 * it has no name, because only a group the team starts by hand has one.
 */
export function teamConversationPane(event: H3Event, slug: string, about: { booking_id?: string; location_id?: string } = {}): MemberPane<CatalogScreenDocument> {
  // The members, and the location or stay the conversation is about, in the page's one batch.
  return { slug, statements: [
    organizationMembersQuery({ query: BATCH_VIEWER.organization, params: [] }),
    ...about.location_id ? [{
      query: `SELECT bl.title FROM business_locations bl WHERE bl.organization_id = ${BATCH_VIEWER.organization} AND bl.id = ? AND ${locationAccessSql(BATCH_VIEWER, 'bl')}`,
      params: [about.location_id],
    }] : about.booking_id ? [{
      query: `SELECT s.starts_at, s.ends_at, s.timezone FROM bookings s JOIN product_stay_configs c ON c.organization_id = s.organization_id AND c.product_id = s.product_id
        WHERE s.organization_id = ${BATCH_VIEWER.organization} AND s.id = ? AND s.product_session_id IS NULL
          AND (${roleMatchesSql(BATCH_VIEWER.role!, rolesAllowing({ operations: ['update'] }))} OR ${stayHomeMemberScope('c', BATCH_VIEWER.member, BATCH_VIEWER.role!)})`,
      params: [about.booking_id],
    }] : [],
  ], read: resources => teamConversation(event, about, resources) }
}

async function teamConversation(event: H3Event, about: { booking_id?: string; location_id?: string }, { env, organization, session, rows }: MemberResources): Promise<CatalogScreenDocument> {
  const access = memberAccessPrincipal(organization, { env, event })
  const members = teamMembersFrom(organizationMembersFrom(rows[0]!))
  const canInvite = await roleAllows({ ...access, permissions: { members: ['invite'] } })
  const subjectRow = rows[1]?.results[0]
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string>) => platformText(locale, `cms.${key}`, values)
  const location = about.location_id ? subjectRow as { title: string } | undefined : undefined
  if (about.location_id && !location) throw new HTTPError({ statusCode: 404, message: 'That conversation location is not available in this workspace', data: { code: 'LOCATION_NOT_FOUND', field: 'location_id' } })
  const booked = about.booking_id && !about.location_id ? subjectRow as { starts_at: string; ends_at: string; timezone: string } | undefined : undefined
  if (about.booking_id && !about.location_id && !booked) throw new HTTPError({ statusCode: 404, message: 'That stay is not in this organization', data: { code: 'STAY_NOT_FOUND', field: 'booking_id' } })
  const stay = booked ? { check_in_date: bookingDay(booked.starts_at, booked.timezone), check_out_date: bookingDay(booked.ends_at, booked.timezone) } : null
  const base = `/dashboard/${encodeURIComponent(organization.slug)}`
  const teammates = members.filter(member => member.id !== session.user.id)
  const subject = about.booking_id ? { booking_id: about.booking_id } : about.location_id ? { location_id: about.location_id } : null
  const topic = location ? location.title : stay ? formatCalendarRange(stay.check_in_date, stay.check_out_date, locale) : null
  const aboutRow = topic ? [{ id: 'about', label: t('about_value_1', { value_1: topic }), group: 'about' }] : []
  const common = { title: t('message_your_team'), presentation: dashboardPresentation,
    ...organization.vertical !== 'service' && organization.vertical !== 'agency' && { lead: t('start_a_conversation_with_someone_already_on_your_team_guest_messages_appear') } }
  if (!teammates.length) {
    return { ...common, fields: [], groups: [{ id: 'team', label: '' }, { id: 'about', label: '' }],
      empty_group: 'members', empty_title: t('you_re_the_only_person_on_this_team'), empty_illustration: '/images/empty-states/team.webp', empty_image_size: 112,
      rows: [canInvite ? { id: 'invite', label: t('invite_a_teammate'), group: 'team', to: `${base}/team/invite` } : { id: 'ask', label: t('ask_the_business_owner_to_invite_a_teammate'), group: 'team' },
        ...aboutRow] }
  }
  return {
    ...common, require_valid_save: true, rows: aboutRow, groups: [{ id: 'about', label: '' }], save_label: t('start'), cancel_label: t('cancel'),
    fields: [
      { key: 'member_user_ids', label: t('message_your_team'), kind: 'tags', hide_label: true, choice_style: 'person', value: '', values: subject ? teammates.filter(member => isOrganizationWideRole(member.role)).map(member => member.id) : [], placeholder: t('search_teammates'),
        choices: teammates.map(member => ({ value: member.id, label: member.name, description: member.email, image: member.image })) },
      // A conversation of two or more teammates may be named; one with a single teammate, or about a stay or a place, is not.
      ...subject || teammates.length < 2 ? [] : [{ key: 'name', label: t('conversation_name'), kind: 'text' as const, value: '', optional: true, omit_empty: true as const, trim: true as const, placeholder: t('optional'), max_length: 100,
        visible_when: [{ field: 'member_user_ids', min_count: 2 }] }],
    ],
    commit: { kind: 'submit_request', path: '/api/dashboard/team/threads?' + new URLSearchParams({ org: organization.slug }), method: 'POST', ...subject ? { base: subject } : {}, idempotency_key: 'idempotency_key', id_key: 'conversation_id', return_to: `${base}/messages/{id}?kind=team` },
    back_to: `${base}/messages`,
  }
}
