import { HTTPError, type H3Event } from 'nitro'
import { presentProductSql } from '~/server/db'
import { prepareMemberSchedulingSettings } from '~/server/domain/member-scheduling'
import type { DashboardOrganizationRow, MemberPane } from '~/server/utils/dashboard-context'
import { prepareOrganizationMembersData } from '~/server/utils/dashboard-members'
import { accountAvailabilityScreen, availabilityOpens, memberProfilePlan } from '~/server/utils/account-screen'
import { applicationLocale } from '~/server/utils/localization'
import { assertRoleAllows, BATCH_VIEWER, bookingHandoversSql, canHandOverBookingsSql, offeringHandoversSql, roleAllows, upcomingPersonalBookingSql, type OrganizationPermissions } from '~/server/utils/member-access'
import { accountAvailabilityPath } from '~/shared/account-screen'
import type { CatalogRow, CatalogScreenDocument } from '~/shared/catalog-screen'
import { listingScreenEndpoint, teamScreenEndpoint, type TeamLeaf } from '~/shared/catalog-routes'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { organizationRoleLabel } from '~/utils/organization-access'
import { formatTimestamp } from '~/utils/timezone'

export const TEAM_LEAVES: readonly TeamLeaf[] = ['index', 'member', 'role']

const AUTH = '/api/auth/organization'
const memberDetailPermission = (own: boolean): OrganizationPermissions => own ? { scheduling: ['own'] } : { members: ['update'] }

/**
 * The team as panes of the business's page: its members and pending invitations, and one member's profile, availability and access, each a
 * document read in the page's batch. `query` is the document's own.
 */
export function organizationTeamPane(event: H3Event, slug: string, leaf: TeamLeaf, query: Record<string, unknown>): MemberPane<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const memberId = String(query.member_id ?? '')
  if (leaf === 'member' && typeof query.section === 'string' && query.section !== 'homes' && query.section !== 'remove') {
    const settings = prepareMemberSchedulingSettings({ sql: BATCH_VIEWER.organization }, memberId)
    const concern = typeof query.concern === 'string' ? query.concern : undefined
    const profile = query.section === 'profile' ? memberProfilePlan({ sql: BATCH_VIEWER.organization }, memberId, locale) : null
    const opened = availabilityOpens(query.section, concern)
    // The row it opens beside it on a wide screen is planned in the same batch.
    return { slug, ...opened ? { opens: `/dashboard/${encodeURIComponent(slug)}/team/${encodeURIComponent(memberId)}${opened}` } : {},
      statements: [{ query: `SELECT id, userId FROM member WHERE id = ? AND organizationId = ${BATCH_VIEWER.organization}`, params: [memberId] }, settings.query, ...profile ? [profile.query] : []],
      read: async ({ organization, userId, rows: [target, saved, identity] }) => {
        const member = target!.results[0] as { id: string; userId: string } | undefined
        if (!member) throw new HTTPError({ statusCode: 404, message: 'Member not found' })
        const canManage = await roleAllows({ organizationId: organization.id, role: organization.role, permissions: { members: ['update'] } })
        await assertRoleAllows({ ...organization, permissions: memberDetailPermission(member.userId === userId) })
        const path = `/dashboard/${encodeURIComponent(slug)}/team/${encodeURIComponent(memberId)}`
        return accountAvailabilityScreen(path, { organization_id: organization.id, member_id: memberId, can_manage: canManage, calendar_sync: false, scheduling: settings.read(saved!) },
          { slug, name: organization.name, canManageBilling: false, own: memberId === organization.memberId, ...(profile ? { profile: profile.read(identity!) } : {}) }, locale, query.section as string, concern, undefined,
          full => { const [section, concern] = full.slice(path.length + 1).split('/'); return { kind: 'catalog_screen', endpoint: teamScreenEndpoint(slug, 'member', { member_id: memberId, section, concern }) } })
      } }
  }
  const team = prepareOrganizationMembersData({ query: BATCH_VIEWER.organization, params: [] })
  const settings = leaf === 'member' ? prepareMemberSchedulingSettings({ sql: BATCH_VIEWER.organization }, memberId) : undefined
  // A member's homes are read for their own page; the list is who they are and what they do.
  const homes = leaf === 'member' ? { query: `SELECT p.id, COALESCE(NULLIF(s.internal_name, ''), p.name) AS name, b.assigned_member_id, g.member_id, m.role, g.access
    FROM products p JOIN product_stay_configs s ON s.product_id = p.id AND s.organization_id = p.organization_id
    JOIN product_booking_configs b ON b.product_id = p.id AND b.organization_id = p.organization_id
    LEFT JOIN listing_message_members g ON g.listing_id = p.id AND g.organization_id = p.organization_id
    LEFT JOIN member m ON m.id = g.member_id AND m.organizationId = p.organization_id
    WHERE p.organization_id = ${BATCH_VIEWER.organization} AND p.kind = 'stay' AND ${presentProductSql('p')} ORDER BY lower(name), p.id`, params: [] } : undefined
  // A member is named as their approved public profile does, as guests and clients read them; the member's own screen reads it from their settings.
  const identities = { query: `SELECT member_id, public_name, public_photo_url FROM member_scheduling
    WHERE organization_id = ${BATCH_VIEWER.organization} AND public_approved = 1 AND length(trim(public_name)) > 0`, params: [] }
  const removing = leaf === 'member' && query.section === 'remove'
  const assigned = (alias: string) => `${alias}.organization_id = ${BATCH_VIEWER.organization} AND ${alias}.assigned_member_id ${leaf === 'index' ? 'IS NOT NULL' : '= ?'}`
  const memberParams = leaf === 'index' ? [] : [memberId, memberId]
  // A member's upcoming bookings, then the consultations and experiences they run, each counted by who takes it by default.
  const handovers = removing ? { query: `WITH handovers AS MATERIALIZED (${bookingHandoversSql(assigned('b'), 'NULL')})
    SELECT 'booking' AS kind, h.recipient AS successor_id, COUNT(*) AS count FROM handovers h GROUP BY 2
    UNION ALL SELECT 'offering', o.recipient, COUNT(*) FROM (${offeringHandoversSql(assigned('c'), 'NULL')}) o GROUP BY 2`, params: memberParams }
    : leaf !== 'role' ? { query: `SELECT b.assigned_member_id AS member_id FROM bookings b WHERE ${assigned('b')} AND ${upcomingPersonalBookingSql('b')}
      UNION SELECT o.assigned_member_id FROM (${offeringHandoversSql(assigned('c'), 'NULL')}) o`, params: memberParams } : undefined
  // Who can take every upcoming booking and offering of the member being removed, by the rule each is held to; a row with no id: the default recipients can.
  const takers = removing ? { query: `SELECT taker.id FROM member taker
    JOIN member departing ON departing.organizationId = taker.organizationId
    WHERE departing.id = ? AND taker.organizationId = ${BATCH_VIEWER.organization} AND ${canHandOverBookingsSql('departing', 'taker.id')}
    UNION ALL SELECT NULL FROM member departing WHERE departing.id = ? AND departing.organizationId = ${BATCH_VIEWER.organization} AND ${canHandOverBookingsSql('departing', 'NULL')}`, params: [memberId, memberId] } : undefined
  const at = team.queries.length
  return { slug, statements: [...team.queries, identities, ...handovers ? [handovers] : [], ...takers ? [takers] : settings ? [settings.query] : [], ...homes ? [homes] : []], read: async ({ env, organization, userId, rows }) => {
    const data = await team.read(env, organization, userId, rows, locale)
    const published: PublishedMembers = new Map((rows[at]!.results as Array<{ member_id: string; public_name: string; public_photo_url: string | null }>).map(row => [row.member_id, row]))
    const upcoming = handovers ? rows[at + 1]!.results : []
    if (takers) return removalDocument(locale, slug, organization, data, published, upcoming as Handover[], memberId, new Set((rows[at + 2]!.results as Array<{ id: string | null }>).map(row => row.id)))
    const moving = new Set((upcoming as Array<{ member_id: string }>).map(row => row.member_id))
    if (leaf === 'index') return teamIndexDocument(locale, slug, organization, data, published, moving)
    const screen = await teamDocument(locale, slug, leaf, query, organization, userId, data, settings ? settings.read(rows[at + 2]!) : undefined, published, moving)
    if (!homes) return screen
    const canManage = await roleAllows({ organizationId: organization.id, role: organization.role, permissions: { members: ['update'] } })
    const assignments = (rows.at(-1)!.results as Array<{ id: string; name: string; assigned_member_id: string | null; member_id: string | null; role: string | null; access: string | null }>).filter(home => canManage || home.member_id === organization.memberId || home.assigned_member_id === organization.memberId)
    const homeRows = (memberId: string, available = false): CatalogRow[] => [...new Map(assignments.filter(home => available || home.member_id === memberId || home.assigned_member_id === memberId).map(home => [home.id, assignments.find(candidate => candidate.id === home.id && candidate.member_id === memberId) ?? home])).values()].map(home => ({
      id: `home-${home.id}`, label: home.name, summary: home.assigned_member_id === memberId ? platformText(locale, 'vertical.host') : home.member_id === memberId ? organizationRoleLabel(home.role!, locale, organization.vertical) : platformText(locale, 'cms.unassigned'),
      to: `/dashboard/${encodeURIComponent(slug)}/products/${encodeURIComponent(home.id)}/team`,
      document: { kind: 'catalog_screen', endpoint: listingScreenEndpoint(slug, home.id, 'team') },
    }))
    if (query.section === 'homes') {
      if (!canManage) throw new HTTPError({ statusCode: 403, message: platformText(locale, 'cms.not_allowed') })
      const held = new Set(homeRows(memberId).map(row => row.id))
      return { title: platformText(locale, 'cms.assign_to_a_home'), presentation: dashboardPresentation, fields: [], rows: homeRows(memberId, true).filter(row => !held.has(row.id)) }
    }
    if (assignments.length) return { ...screen, groups: [...screen.groups ?? [], { id: 'homes', label: platformText(locale, 'cms.places_to_stay') }], rows: [...screen.rows, ...homeRows(memberId).map(row => ({ ...row, group: 'homes' })), ...(canManage && homeRows(memberId).length < new Set(assignments.map(home => home.id)).size ? [{ id: 'assign-home', group: 'homes', label: platformText(locale, 'cms.assign_to_a_home'), to: `/dashboard/${encodeURIComponent(slug)}/team/${encodeURIComponent(memberId)}/homes`, document: { kind: 'catalog_screen' as const, endpoint: teamScreenEndpoint(slug, 'member', { member_id: memberId, section: 'homes' }) } }] : [])] }
    return screen
  } }
}

type PublishedMembers = Map<string, { public_name: string; public_photo_url: string | null }>
/** A member's upcoming bookings, or the offerings they run, by the member each goes to when they are removed. */
type Handover = { kind: 'booking' | 'offering'; successor_id: string | null; count: number }

/** How a member is named on every Team screen: their approved public name, then their account's. */
const memberName = (member: TeamData['members'][number], publicName?: string | null) => publicName?.trim() || member.user.name || member.user.email

type TeamData = Awaited<ReturnType<ReturnType<typeof prepareOrganizationMembersData>['read']>>

async function teamDocument(locale: string, slug: string, leaf: TeamLeaf, query: Record<string, unknown>, organization: DashboardOrganizationRow, userId: string, data: TeamData,
  schedule: ReturnType<ReturnType<typeof prepareMemberSchedulingSettings>['read']> | undefined, published: PublishedMembers, moving: Set<string>): Promise<CatalogScreenDocument> {
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const base = `/dashboard/${encodeURIComponent(slug)}/team`
  const link = (to: string, endpoint: string) => ({ to, document: { kind: 'catalog_screen' as const, endpoint } })

  if (leaf === 'member') {
    const memberId = String(query.member_id ?? '')
    const member = data.members.find(row => row.id === memberId)
    if (!member) throw new HTTPError({ statusCode: 404, message: 'Member not found' })
    await assertRoleAllows({ ...organization, permissions: memberDetailPermission(member.userId === userId) })
    const path = `${base}/${encodeURIComponent(memberId)}`
    const name = memberName(member, schedule?.public_approved ? schedule.public_name : null)
    const index = accountAvailabilityScreen(path, { organization_id: organization.id, member_id: memberId, can_manage: member.roleChoices.length > 0, calendar_sync: false, scheduling: schedule! },
      { slug, name: organization.name, canManageBilling: false, own: memberId === organization.memberId }, locale, undefined, undefined, undefined,
      full => { const [section, concern] = full.slice(path.length + 1).split('/'); return { kind: 'catalog_screen', endpoint: teamScreenEndpoint(slug, 'member', { member_id: memberId, section, concern }) } })
    const access: CatalogRow[] = [
      ...member.roleChoices.length ? [{ id: 'role', group: 'access', label: t('role'), summary: member.roleLabel, ...link(`${path}/role`, teamScreenEndpoint(slug, 'role', { member_id: memberId })) }] : [],
      ...member.canRemove ? [{ id: 'remove', group: 'access', label: t('remove_member'), ...removeMember(t, slug, organization.id, member, name, moving.has(member.id)) }] : [],
    ]
    // Your own Google Calendar sync lives in your account's availability; another member's is theirs to connect.
    const own = member.userId === userId
    const connect = (row: CatalogRow): CatalogRow => ({ ...row, to: `${accountAvailabilityPath(organization.id)}/google-calendar`, document: undefined })
    return { ...index, title: name, back_to: base, groups: [...(index.groups ?? []).filter(group => own || group.id !== 'connect'), { id: 'access', label: '' }],
      rows: [...(index.rows ?? []).flatMap(row => row.group !== 'connect' ? [row] : own ? [connect(row)] : []), ...access] }
  }

  if (leaf === 'role') {
    const member = data.members.find(row => row.id === query.member_id)
    if (!member || !member.roleChoices.length) throw new HTTPError({ statusCode: 404, message: 'Member not found' })
    const name = memberName(member, published.get(member.id)?.public_name)
    const held = member.role.split(',').map(role => role.trim())
    return { title: t('role_for_value_1', { value_1: name }), presentation: dashboardPresentation,
      fields: [{ key: 'role', label: t('role_for_value_1', { value_1: name }), kind: 'tags', value: '', values: member.roleChoices.map(choice => choice.value).filter(value => held.includes(value)),
        choices: member.roleChoices }],
      rows: [], save_label: t('save'), cancel_label: t('cancel'), allow_unchanged: false,
      commit: { kind: 'submit_request', path: `/api/dashboard/members/role?${new URLSearchParams({ org: slug })}`, method: 'POST', base: { member_id: member.id }, return_key: 'to' } }
  }

  throw new HTTPError({ statusCode: 404, message: 'Not found' })
}

/**
 * Removing a member, asked first: they lose the workspace and its team conversations. One with upcoming bookings or offerings they run is removed from a form
 * that also says who takes them; Better Auth removes the member, and the departure moves the bookings in the same batch that releases the rest.
 */
function removeMember(t: (key: string, values?: Record<string, string | number>) => string, slug: string, organizationId: string, member: TeamData['members'][number], name: string, handsOver: boolean) {
  const base = `/dashboard/${encodeURIComponent(slug)}/team`
  if (handsOver) return { to: `${base}/${encodeURIComponent(member.id)}/remove`, document: { kind: 'catalog_screen' as const, endpoint: teamScreenEndpoint(slug, 'member', { member_id: member.id, section: 'remove' }) } }
  return { action: { kind: 'request' as const, label: t('remove_member'), return_to: base,
    confirm: { title: t('remove_value_1_bfc45b', { value_1: name }), detail: t('they_lose_access_to_this_workspace_and_its_team_conversations'), confirm_label: t('remove_member'), cancel_label: t('cancel') },
    requests: [{ path: `${AUTH}/remove-member`, method: 'POST' as const, body: { memberIdOrEmail: member.id, organizationId } }] } }
}

/**
 * The removal of a member with upcoming bookings or offerings they run: who takes them — by default each booking's offering's person and
 * the owner for their offerings, or one member for all — checked as each is held to. Whether that person is free at each booking is
 * checked when the removal is saved, which names any booking they cannot take.
 */
function removalDocument(locale: string, slug: string, organization: DashboardOrganizationRow, data: TeamData, published: PublishedMembers, handovers: Handover[], memberId: string, takers: Set<string | null>): CatalogScreenDocument {
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const base = `/dashboard/${encodeURIComponent(slug)}/team`
  const member = data.members.find(row => row.id === memberId)
  if (!member?.canRemove) throw new HTTPError({ statusCode: 404, message: 'Member not found' })
  const defaultAvailable = takers.has(null)
  const successors = new Set(handovers.map(row => row.successor_id))
  const onlySuccessor = successors.size === 1 ? data.members.find(row => row.id === [...successors][0]) : undefined
  const choices = [
    ...defaultAvailable ? [{ value: 'default', label: onlySuccessor ? memberName(onlySuccessor, published.get(onlySuccessor.id)?.public_name) : t('each_offering_s_person'), body: {} }] : [],
    ...data.members.filter(row => takers.has(row.id) && row.id !== onlySuccessor?.id).map(row => ({ value: row.id, label: memberName(row, published.get(row.id)?.public_name), body: { assigned_member_id: row.id } })),
  ]
  return { title: t('remove_value_1_bfc45b', { value_1: memberName(member, published.get(member.id)?.public_name) }), presentation: dashboardPresentation, rows: [],
    back_to: `${base}/${encodeURIComponent(memberId)}`, lead: t('they_lose_access_to_this_workspace_and_its_team_conversations'),
    fields: handovers.length ? [{ key: 'handover', label: t('their_upcoming_bookings_and_the_offerings_they_run_move_to'), kind: 'radio', value: defaultAvailable ? 'default' : '', choices }] : [],
    ...!choices.length ? { save_blocked: t('no_eligible_team_members_for_these_bookings') } : {},
    save_label: t('remove_member'), cancel_label: t('cancel'), allow_unchanged: true,
    commit: { kind: 'submit_request', path: `${AUTH}/remove-member`, method: 'POST', base: { memberIdOrEmail: member.id, organizationId: organization.id }, return_to: base } }
}

/** The list: members, then the invitations still open. */
async function teamIndexDocument(locale: string, slug: string, organization: DashboardOrganizationRow, data: TeamData, published: PublishedMembers, moving: Set<string>): Promise<CatalogScreenDocument> {
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const organizationId = organization.id
  const base = `/dashboard/${encodeURIComponent(slug)}/team`
  const link = (to: string, endpoint: string) => ({ to, document: { kind: 'catalog_screen' as const, endpoint } })
  const [canOpenOwn, canOpenOthers] = await Promise.all([
    roleAllows({ ...organization, permissions: memberDetailPermission(true) }),
    roleAllows({ ...organization, permissions: memberDetailPermission(false) }),
  ])
  const members = data.members.map((member): CatalogRow => {
    const name = memberName(member, published.get(member.id)?.public_name)
    return {
    id: member.id, group: 'members', label: name + (member.isCurrentUser ? ` ${t('you')}` : ''), summary: member.user.email, summary_style: 'email',
    // Name and photo are one identity: an approved profile without a photo shows its own initial, not the account's photo.
    image: published.has(member.id) ? published.get(member.id)!.public_photo_url : member.user.image, avatar: true, lines: [member.roleLabel],
    ...(member.isCurrentUser ? canOpenOwn : canOpenOthers) ? link(`${base}/${encodeURIComponent(member.id)}`, teamScreenEndpoint(slug, 'member', { member_id: member.id })) : {},
    ...member.canRemove ? { menu_label: t('options_for_value_1', { value_1: name }),
      menu: [{ id: 'remove', label: t('remove_member'), icon: 'i-lucide-trash-2', ...removeMember(t, slug, organizationId, member, name, moving.has(member.id)) }] } : {},
  } })
  const invitations = data.invitations.map((invitation): CatalogRow => ({
    id: invitation.id, group: 'invitations', label: invitation.email, label_lines: 1, status: invitation.delivery.failed ? 'error' : 'neutral',
    summary: t('value_1_expires_value_2', { value_1: [invitation.roleLabel, invitation.delivery.sent_at && t('sent_value_1', { value_1: formatTimestamp(invitation.delivery.sent_at, locale, organization.timezone, { dateStyle: 'medium' }) })].filter(Boolean).join(' · '), value_2: formatTimestamp(invitation.expiresAt, locale, organization.timezone, { dateStyle: 'medium' }) }),
    lines: invitation.delivery.sent_at ? [] : [t('invitation_not_sent')],
    // What is done to an invitation is in its own •••: send it again, or take it back.
    ...invitation.canResend || invitation.canCancel ? { menu_label: t('options_for_value_1', { value_1: invitation.email }), menu: [
      ...invitation.canResend ? [{ id: 'resend', label: t('resend_invitation'), action: { kind: 'request' as const, label: t('resend_invitation'), return_to: base,
        requests: [{ path: `${AUTH}/invite-member`, method: 'POST' as const, body: { organizationId, email: invitation.email, role: invitation.role, resend: true } }] } }] : [],
      ...invitation.canCancel ? [{ id: 'revoke', label: t('revoke_invitation'), action: { kind: 'request' as const, label: t('revoke_invitation'), return_to: base,
        confirm: { title: t('revoke_invitation'), detail: invitation.email, confirm_label: t('revoke_invitation'), cancel_label: t('cancel') },
        requests: [{ path: `${AUTH}/cancel-invitation`, method: 'POST' as const, body: { invitationId: invitation.id } }] } }] : [],
    ] } : {},
  }))
  return { title: t('team'), presentation: dashboardPresentation, fields: [], empty_title: t('no_members_found_for_this_organization'), empty_illustration: '/images/empty-states/team.webp', empty_image_size: 112,
    ...data.inviteRoles.length ? { header_actions: [{ id: 'invite', label: t('invite_a_team_member'), icon: 'i-lucide-user-plus', to: `${base}/invite` }] } : {},
    // A law firm's team is its attorneys and legal staff.
    groups: [{ id: 'members', label: organization.vertical === 'service' ? platformText(locale, 'vertical.service.team') : t('members') }, ...data.canViewInvitations ? [{ id: 'invitations', label: t('pending_invitations'), empty_label: t('no_pending_invitations'), empty_illustration: '/images/empty-states/team.webp' }] : []],
    rows: [...members, ...invitations] }
}
