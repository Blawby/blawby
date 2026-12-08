import { HTTPError, type H3Event } from 'nitro'
import { getQuery } from 'nitro/h3'
import { prepareMemberSchedulingSettings, readMemberSchedulingSettings } from '~/server/domain/member-scheduling'
import { getDashboardMemberContext, readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { getOrganizationMembersData } from '~/server/utils/dashboard-members'
import { accountAvailabilityScreen } from '~/server/utils/account-screen'
import { applicationLocale } from '~/server/utils/localization'
import { assertRoleAllows, BATCH_VIEWER, roleAllows } from '~/server/utils/member-access'
import { accountAvailabilityPath } from '~/shared/account-screen'
import { teamScreenEndpoint, type CatalogRow, type CatalogScreenDocument, type TeamLeaf } from '~/shared/catalog-screen'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { platformText } from '~/shared/platform-locales'
import { organizationRoleLabel } from '~/utils/organization-access'
import { formatTimestamp } from '~/utils/timezone'

export const TEAM_LEAVES: readonly TeamLeaf[] = ['index', 'member', 'role', 'invitation']

const AUTH = '/api/auth/organization'

/** The team: its members and pending invitations, one member's profile, availability and access, and one invitation, each a document. */
export async function readOrganizationTeamScreen(event: H3Event, slug: string, leaf: TeamLeaf): Promise<CatalogScreenDocument> {
  if (leaf === 'index') return readTeamIndex(event, slug)
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const query = getQuery(event)
  const base = `/dashboard/${encodeURIComponent(slug)}/team`
  const link = (to: string, endpoint: string) => ({ to, document: { kind: 'catalog_screen' as const, endpoint } })

  if (leaf === 'member' && typeof query.section === 'string') {
    const memberId = String(query.member_id ?? '')
    const settings = prepareMemberSchedulingSettings({ sql: BATCH_VIEWER.organization }, memberId)
    const { organization, userId, rows: [target, saved] } = await readDashboardMemberResources(event, { slug }, [
      { query: `SELECT id, userId FROM member WHERE id = ? AND organizationId = ${BATCH_VIEWER.organization}`, params: [memberId] }, settings.query])
    const member = target!.results[0] as { id: string; userId: string } | undefined
    if (!member) throw new HTTPError({ statusCode: 404, message: 'Member not found' })
    const canManage = await roleAllows({ organizationId: organization.id, role: organization.role, permissions: { members: ['update'] } })
    await assertRoleAllows({ organizationId: organization.id, role: organization.role, permissions: member.userId === userId ? { scheduling: ['own'] } : { members: ['update'] } })
    const path = `${base}/${encodeURIComponent(memberId)}`
    const schedule = settings.read(saved!)
    return accountAvailabilityScreen(path, { organization_id: organization.id, member_id: memberId, can_manage: canManage, calendar_sync: false, scheduling: schedule },
      { slug, name: organization.name, canManageBilling: false, own: memberId === organization.memberId }, locale, query.section, typeof query.concern === 'string' ? query.concern : undefined, undefined,
      full => { const [section, concern] = full.slice(path.length + 1).split('/'); return { kind: 'catalog_screen', endpoint: teamScreenEndpoint(slug, 'member', { member_id: memberId, section, concern }) } })
  }

  const { env, db, organization, userId } = await getDashboardMemberContext(event, { organizationSlug: slug })
  const data = await getOrganizationMembersData(env, organization, userId)

  if (leaf === 'member') {
    const memberId = String(query.member_id ?? '')
    const member = data.members.find(row => row.id === memberId)
    if (!member) throw new HTTPError({ statusCode: 404, message: 'Member not found' })
    await assertRoleAllows({ organizationId: organization.id, role: organization.role, permissions: member.userId === userId ? { scheduling: ['own'] } : { members: ['update'] } })
    const path = `${base}/${encodeURIComponent(memberId)}`
    const schedule = await readMemberSchedulingSettings(db, organization.id, memberId)
    const name = member.user.name || member.user.email
    const index = accountAvailabilityScreen(path, { organization_id: organization.id, member_id: memberId, can_manage: member.roleChoices.length > 0, calendar_sync: false, scheduling: schedule },
      { slug, name: organization.name, canManageBilling: false, own: memberId === organization.memberId }, locale, undefined, undefined, undefined,
      full => { const [section, concern] = full.slice(path.length + 1).split('/'); return { kind: 'catalog_screen', endpoint: teamScreenEndpoint(slug, 'member', { member_id: memberId, section, concern }) } })
    const access: CatalogRow[] = [
      ...member.roleChoices.length ? [{ id: 'role', group: 'access', label: t('role_for_value_1', { value_1: name }), summary: organizationRoleLabel(member.role, locale), ...link(`${path}/role`, teamScreenEndpoint(slug, 'role', { member_id: memberId })) }] : [],
      ...member.canRemove ? [{ id: 'remove', group: 'access', label: t('remove_member'), action: { kind: 'request' as const, label: t('remove_member'), return_to: base,
        confirm: { title: t('remove_value_1_bfc45b', { value_1: name }), detail: t('they_lose_access_to_this_workspace_and_its_team_conversations'), confirm_label: t('remove_member'), cancel_label: t('cancel') },
        requests: [{ path: `${AUTH}/remove-member`, method: 'POST' as const, body: { memberIdOrEmail: memberId, organizationId: organization.id } }] } }] : [],
    ]
    return { ...index, title: name, back_to: base, auto_open: undefined, groups: [...(index.groups ?? []).filter(group => group.id !== 'connect'), { id: 'access', label: '' }],
      rows: [...(index.rows ?? []).filter(row => row.group !== 'connect'), ...access] }
  }

  if (leaf === 'role') {
    const member = data.members.find(row => row.id === query.member_id)
    if (!member || !member.roleChoices.length) throw new HTTPError({ statusCode: 404, message: 'Member not found' })
    const name = member.user.name || member.user.email
    const held = member.role.split(',').map(role => role.trim())
    return { title: t('role_for_value_1', { value_1: name }), presentation: dashboardPresentation,
      fields: [{ key: 'role', label: t('role_for_value_1', { value_1: name }), kind: 'tags', value: '', values: member.roleChoices.map(choice => choice.value).filter(value => held.includes(value)),
        choices: member.roleChoices.map(choice => ({ value: choice.value, label: organizationRoleLabel(choice.value, locale) })) }],
      rows: [], save_label: t('save'),
      commit: { kind: 'submit_request', path: `/api/dashboard/members/role?${new URLSearchParams({ org: slug })}`, method: 'POST', base: { member_id: member.id }, return_key: 'to' } }
  }

  const invitation = data.invitations.find(row => row.id === query.invitation_id)
  if (!invitation) throw new HTTPError({ statusCode: 404, message: 'Invitation not found' })
  return { title: invitation.email, lead: invitation.delivery.message, presentation: dashboardPresentation, fields: [], back_to: base,
    rows: [
      ...invitation.canResend ? [{ id: 'resend', label: t('resend_invitation'), action: { kind: 'request' as const, label: t('resend_invitation'), return_to: base,
        requests: [{ path: `${AUTH}/invite-member`, method: 'POST' as const, body: { organizationId: organization.id, email: invitation.email, role: invitation.role, resend: true } }] } }] : [],
      ...invitation.canCancel ? [{ id: 'revoke', label: t('revoke_invitation'), action: { kind: 'request' as const, label: t('revoke_invitation'), return_to: base,
        requests: [{ path: `${AUTH}/cancel-invitation`, method: 'POST' as const, body: { invitationId: invitation.id } }] } }] : [],
    ] }
}

/** The list: members, then the invitations still open. */
export async function readTeamIndex(event: H3Event, slug: string): Promise<CatalogScreenDocument> {
  const locale = applicationLocale(event)
  const t = (key: string, values?: Record<string, string | number>) => platformText(locale, `cms.${key}`, values)
  const { env, organization, userId } = await getDashboardMemberContext(event, { organizationSlug: slug })
  const data = await getOrganizationMembersData(env, organization, userId)
  const base = `/dashboard/${encodeURIComponent(slug)}/team`
  const link = (to: string, endpoint: string) => ({ to, document: { kind: 'catalog_screen' as const, endpoint } })
  const members = data.members.map((member): CatalogRow => ({
    id: member.id, group: 'members', label: (member.user.name || member.user.email) + (member.isCurrentUser ? ` ${t('you')}` : ''), summary: member.user.email,
    image: member.user.image, avatar: true, badge: { label: organizationRoleLabel(member.role, locale), tone: 'neutral' },
    ...member.isCurrentUser ? { to: accountAvailabilityPath(organization.id) } : link(`${base}/${encodeURIComponent(member.id)}`, teamScreenEndpoint(slug, 'member', { member_id: member.id })),
  }))
  const invitations = data.invitations.map((invitation): CatalogRow => ({
    id: invitation.id, group: 'invitations', label: invitation.email, status: invitation.delivery.failed ? 'error' : 'neutral',
    summary: `${organizationRoleLabel(invitation.role, locale)} · ${t('value_1_expires_value_2', { value_1: platformText(locale, 'cms_metadata.registry.pending_331551'), value_2: formatTimestamp(invitation.expiresAt, locale, 'UTC', { dateStyle: 'medium' }) })} · ${invitation.delivery.message}`,
    ...invitation.canResend || invitation.canCancel ? link(`${base}/invitations/${encodeURIComponent(invitation.id)}`, teamScreenEndpoint(slug, 'invitation', { invitation_id: invitation.id })) : {},
  }))
  return { title: t('team'), presentation: dashboardPresentation, fields: [], empty_title: t('no_members_found_for_this_organization'), empty_illustration: '/images/empty-states/team.webp', empty_image_size: 112,
    ...data.inviteRoles.length ? { header_actions: [{ id: 'invite', label: t('invite_a_team_member'), icon: 'i-lucide-user-plus', to: `${base}/invite` }] } : {},
    groups: [{ id: 'members', label: t('members') }, ...data.canViewInvitations ? [{ id: 'invitations', label: t('pending_invitations'), empty_label: t('no_pending_invitations') }] : []],
    rows: [...members, ...invitations] }
}
