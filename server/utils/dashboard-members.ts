import { formatTimestamp } from '~/utils/timezone'
import { dashboardPresentation } from '~/shared/dashboard-presentation'
import type { CatalogField } from '~/shared/catalog-screen'
import { finishCatalogDocument } from './dashboard-catalog'
import { applicationLocale } from '~/server/utils/localization'
import { platformText } from '~/shared/platform-locales'
import { HTTPError, type H3Event } from 'nitro'
import { staffAccessWritesEnabled, staffListingsQuery } from '~/server/domain/listing-access'
import { createAuth, organizationOptions, type CloudflareEnv } from '~/server/utils/auth'
import { BATCH_VIEWER, organizationMembersFrom, organizationMembersQuery, roleAllows } from '~/server/utils/member-access'
import { executeBatch, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { readDashboardMemberResources } from '~/server/utils/dashboard-context'
import { accountAvailabilityPath } from '~/shared/account-screen'
import { isDeliverySent } from '~/server/domain/guest-threads/deliveries'
import { isOrganizationRole, listingAccessDefinitions, organizationRoleDefinitions, organizationRoleLabel, rolesOfferedForVertical, type OrganizationRole } from '~/utils/organization-access'
import type { GuestThreadDeliveryRow } from '~/server/domain/guest-threads/types'

type InvitationDelivery = Pick<GuestThreadDeliveryRow, 'status' | 'provider' | 'provider_message_id' | 'error' | 'created_at'>

export async function getInvitationDeliveries(db: DbClient, organizationId: string, invitations: { id: string }[]) {
  if (!invitations.length) return new Map<string, InvitationDelivery>()
  const [rows] = await executeBatch(db, [invitationDeliveriesQuery({ query: '?', params: [organizationId] }, { query: 'SELECT value AS id FROM json_each(?)', params: [JSON.stringify(invitations.map(invitation => invitation.id))] })])
  return invitationDeliveriesFrom(rows!)
}

/**
 * The latest email receipt of each invitation `ids` selects. The invitation's audit entry owns every send: Better Auth can update expiresAt when
 * resending, and the stored expiry has lower precision than the email hook.
 */
function invitationDeliveriesQuery(organization: BatchQuery, ids: BatchQuery): BatchQuery {
  return { query: `
    SELECT requested.id AS invitationId, d.status, d.provider, d.provider_message_id, d.error, d.created_at
    FROM (${ids.query}) requested
    JOIN activity_entries a ON a.dedupe_key = 'organization-invitation:' || requested.id
      AND a.organization_id = ${organization.query} AND a.event_name = 'member.invited'
    JOIN guest_thread_deliveries d ON d.id = (
      SELECT receipt.id FROM guest_thread_deliveries receipt
      WHERE receipt.activity_entry_id = a.id AND receipt.channel = 'email'
      ORDER BY receipt.created_at DESC, receipt.id DESC LIMIT 1
    )`, params: [...ids.params ?? [], ...organization.params ?? []] }
}

const invitationDeliveriesFrom = (result: D1Result) =>
  new Map((result.results as Array<InvitationDelivery & { invitationId: string }>).map(({ invitationId, ...delivery }) => [invitationId, delivery]))

/** The members list of a business, read by the dashboard's batch or this request's own. */
export async function getOrganizationMembersData(env: CloudflareEnv, organization: { id: string; role: string; vertical: string | null; timezone: string }, userId: string, locale: string) {
  const plan = prepareOrganizationMembersData({ query: '?', params: [organization.id] })
  return plan.read(env, organization, userId, await executeBatch(env.DB, plan.queries, { operation: 'Read the team' }), locale)
}

/**
 * The business's members and pending invitations with each invitation's email receipt, as statements: Better Auth's member, user and invitation
 * rows, selected as its organization adapter's listMembers and findPendingInvitations select them (`organizationMembersQuery`).
 */
export function prepareOrganizationMembersData(organization: BatchQuery) {
  const org = organization.query, params = organization.params ?? []
  const pending = { query: `SELECT id FROM invitation WHERE organizationId = ${org} AND status = 'pending' AND expiresAt > unixepoch()`, params }
  return { queries: [
    organizationMembersQuery(organization),
    { query: `SELECT id, email, role, expiresAt, createdAt FROM invitation WHERE id IN (${pending.query})`, params },
    invitationDeliveriesQuery(organization, pending),
  ], read: (env: CloudflareEnv, organization: { id: string; role: string; vertical: string | null; timezone: string }, userId: string, [members, invited, receipts]: D1Result[], locale: string) =>
    organizationMembersData(env, organization, userId, locale, organizationMembersFrom(members!),
    (invited!.results as Array<{ id: string; email: string; role: string; expiresAt: number; createdAt: number }>)
      .map(invitation => ({ ...invitation, expiresAt: new Date(invitation.expiresAt * 1000), createdAt: new Date(invitation.createdAt * 1000) })), invitationDeliveriesFrom(receipts!)) }
}

/** Roles and states are named in `locale`, in the workspace's vertical's words, as the Team screen names them. */
async function organizationMembersData(env: CloudflareEnv, organization: { id: string; role: string; vertical: string | null; timezone: string }, userId: string, locale: string,
  memberRows: Array<{ id: string; userId: string; role: string; user: { name: string; email: string; image: string | null } }>,
  pendingRows: Array<{ id: string; email: string; role: string; expiresAt: Date; createdAt: Date }>, deliveries: Map<string, InvitationDelivery>) {
  const principal = { organizationId: organization.id, role: organization.role }
  const [canInvite, canCancel, canUpdate, canRemove] = await Promise.all([
    roleAllows({ ...principal, permissions: { invitation: ['create'] } }),
    roleAllows({ ...principal, permissions: { invitation: ['cancel'] } }),
    roleAllows({ ...principal, permissions: { member: ['update'] } }),
    roleAllows({ ...principal, permissions: { member: ['delete'] } }),
  ])
  const creatorRole = organizationOptions.creatorRole
  const hasCreatorRole = (role: string) => role.split(',').map(value => value.trim()).includes(creatorRole)
  const canGrantOwner = hasCreatorRole(organization.role)
  const memberRoles = rolesOfferedForVertical(organization.vertical).filter(role => staffAccessWritesEnabled(env) || !organizationRoleDefinitions()[role].vertical)
  const roleChoices = memberRoles
    .filter(role => role !== creatorRole || canGrantOwner)
    .map(value => ({ value, label: organizationRoleLabel(value, locale, organization.vertical) }))
  const inviteRoles = canInvite ? roleChoices.filter(({ value }) => !organizationRoleDefinitions()[value].vertical) : []
  const canViewInvitations = canInvite || canCancel
  const invitationRows = canViewInvitations ? pendingRows : []
  const roleOrder = new Map([['owner', 0], ['admin', 1]])
  const members = memberRows.sort((left, right) => (roleOrder.get(left.role) ?? 99) - (roleOrder.get(right.role) ?? 99) || left.user.name.localeCompare(right.user.name))
    .map(member => {
      const owner = hasCreatorRole(member.role)
      return {
        id: member.id,
        userId: member.userId,
        isCurrentUser: member.userId === userId,
        user: { name: member.user.name, email: member.user.email, image: member.user.image ?? null },
        role: member.role,
        roleLabel: organizationRoleLabel(member.role, locale, organization.vertical),
        // Your own roles too: Better Auth refuses the one change it forbids, a last owner dropping the owner role. A role the member holds is
        // always a choice, offered here or not, so it stays chosen until it is unticked.
        roleChoices: canUpdate && (!owner || canGrantOwner) ? [...roleChoices, ...member.role.split(',').map(value => value.trim())
          .filter(value => isOrganizationRole(value) && !roleChoices.some(choice => choice.value === value))
          .map(value => ({ value: value as OrganizationRole, label: organizationRoleLabel(value, locale, organization.vertical) }))] : [],
        canRemove: canRemove && !owner && member.userId !== userId,
      }
    })
  const invitations = invitationRows.sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
    .map(invitation => {
      const delivery = deliveries.get(invitation.id) ?? null
      return {
        id: invitation.id,
        email: invitation.email,
        role: invitation.role,
        roleLabel: organizationRoleLabel(invitation.role, locale, organization.vertical),
        expiresAt: invitation.expiresAt,
        statusLabel: platformText(locale, 'cms_metadata.registry.pending_331551'),
        canResend: canInvite && (!hasCreatorRole(invitation.role) || canGrantOwner),
        canCancel,
        // Whether the email went and when; the provider's own state stays in its delivery row.
        delivery: {
          sent: delivery !== null && isDeliverySent(delivery),
          failed: delivery?.status === 'failed',
          sent_at: delivery !== null && isDeliverySent(delivery) ? delivery.created_at : null,
          // Released iPhone builds (contract/1.9.6-74) show this sentence under the invitation.
          message: delivery !== null && isDeliverySent(delivery)
            ? platformText(locale, 'cms.sent_value_1', { value_1: formatTimestamp(delivery.created_at, locale, organization.timezone, { dateStyle: 'medium' }) })
            : platformText(locale, delivery?.status === 'failed' ? 'cms.invitation_not_sent' : 'cms.invitation_saved_email_delivery_is_unconfirmed'),
        },
      }
    })

  return { members, invitations, inviteRoles, canViewInvitations }
}

/**
 * The staff invitation form, with the listings a role's access may name read in the membership's batch. `released` answers the form as the
 * iPhone builds through contract/1.9.6-74 request it (`/api/dashboard/members?view=invite`): their own labels, roles and listings.
 */
export async function readStaffInviteForm(event: H3Event, released = false) {
  const listingQuery = staffListingsQuery(BATCH_VIEWER.organization, `(SELECT vertical FROM organization WHERE id = ${BATCH_VIEWER.organization})`)
  const { env, organization, rows } = await readDashboardMemberResources(event, undefined, [listingQuery])
  const staffListings = rows[0]!.results as Array<{ listing_id: string; label: string }>
  const locale = applicationLocale(event)
  const text = (key: string) => platformText(locale, key)
  const canInvite = await roleAllows({ organizationId: organization.id, role: organization.role, permissions: { invitation: ['create'] } })
  if (!canInvite) throw new HTTPError({ statusCode: 403, message: 'You cannot invite staff to this workspace', data: { code: 'FORBIDDEN' } })
  const enabled = staffAccessWritesEnabled(env)
  const definitions = organizationRoleDefinitions(locale, organization.vertical)
  const roles = rolesOfferedForVertical(organization.vertical)
    .filter(role => enabled || !definitions[role].vertical)
    .filter(role => role !== 'owner' || organization.role.split(',').some(value => value.trim() === 'owner'))
  const listings = enabled ? staffListings : []
  const selected = event.url.searchParams.get('listing_id')
  if (selected && !listings.some(listing => listing.listing_id === selected)) throw new HTTPError({ statusCode: 404, message: text('cms.page_not_found') })
  const access = listingAccessDefinitions(locale)
  const withAccess = roles.filter(role => definitions[role].access.length)
  const levels = [...new Set(withAccess.flatMap(role => definitions[role].access))]
  const field = (key: string, label: string, kind: CatalogField['kind'], extra: Partial<CatalogField> = {}): CatalogField => ({ key, label, value: '', kind, optional: false, ...extra })
  if (released) return { organization_id: organization.id, title: text('cms.invite_a_team_member'),
    email_label: text('cms.email_address'), role_label: text('cms.role'), listing_label: text('cms.listing_access'), no_access_label: text('cms.no_additional_access'),
    save_label: text('cms_metadata.registry.send_invite_76a13f'), resend_label: text('cms.resend_invitation'),
    roles: roles.map(value => ({ value, label: definitions[value].label, description: definitions[value].description,
      access: enabled ? definitions[value].access.map(value => ({ value, label: access[value] })) : [] })),
    listings,
  }
  return finishCatalogDocument(event, {
    title: text('cms.invite_a_team_member'), presentation: dashboardPresentation, rows: [], require_valid_save: true,
    save_label: text('cms_metadata.registry.send_invite_76a13f'), cancel_label: text('cms.cancel'),
    fields: [
      field('email', text('cms.email_address'), 'email', { trim: true, max_length: 320 }),
      field('role', text('cms.role'), 'tags', { values: [], choices: roles.map(value => ({ value, label: definitions[value].label, description: definitions[value].description })) }),
      // A listing left at no additional access is not sent; the others send `listing_access` as each listing's level.
      ...(withAccess.length ? listings.map(listing => field('listing_access.' + listing.listing_id, listing.label, 'select', {
        optional: true, omit_empty: true, value: listing.listing_id === selected ? 'tasks' : '',
        choices: [{ value: '', label: text('cms.no_additional_access') }, ...levels.map(level => ({ value: level, label: access[level] }))],
        visible_when: [{ field: 'role', values: withAccess }],
      })) : []),
    ],
    commit: { kind: 'submit_request', path: '/api/dashboard/members/invitations?org=' + encodeURIComponent(organization.slug), method: 'POST',
      return_to: '/dashboard/' + encodeURIComponent(organization.slug) + '/team' },
  })
}

/** Better Auth owns the invitation; the dashboard waits for the email receipt before reporting it sent. */
export async function inviteStaffMember(event: H3Event, env: CloudflareEnv, db: DbClient, organization: { id: string }, body: { email: string; role: string[]; listing_access?: Record<string, string> }) {
  const grants = Object.entries(body.listing_access ?? {}).map(([listing_id, access]) => ({ listing_id, access }))
  const invitation = await createAuth(env).api.createInvitation({
    headers: event.req.headers,
    body: { organizationId: organization.id, email: body.email, role: body.role as OrganizationRole[], ...(grants.length ? { listing_access: JSON.stringify(grants) } : {}) },
  })
  const delivery = (await getInvitationDeliveries(db, organization.id, [invitation])).get(invitation.id)
  if (!delivery || !isDeliverySent(delivery)) throw new HTTPError({ statusCode: 502, message: delivery?.error ?? platformText(applicationLocale(event), 'cms.invitation_saved_email_delivery_is_unconfirmed'), data: { invitation_id: invitation.id } })
  return { invitation_id: invitation.id }
}

/**
 * Changes a member's roles and says which screen the signed-in user opens next: the member for someone else, and for oneself the team when the new role still reads members, else the availability the role keeps.
 */
export async function changeMemberRole(event: H3Event, env: CloudflareEnv, db: DbClient, organization: { id: string; slug: string }, userId: string, body: { member_id: string; role: string[] }) {
  const member = await queryFirst<{ userId: string }>(db, 'SELECT userId FROM member WHERE id = ? AND organizationId = ?', [body.member_id, organization.id])
  if (!member) throw new HTTPError({ statusCode: 404, message: 'Member not found', data: { code: 'MEMBER_NOT_FOUND' } })
  const updated = await createAuth(env).api.updateMemberRole({ headers: event.req.headers, body: { organizationId: organization.id, memberId: body.member_id, role: body.role as OrganizationRole[] } })
  const base = `/dashboard/${encodeURIComponent(organization.slug)}`
  if (member.userId !== userId) return { to: `${base}/team/${encodeURIComponent(body.member_id)}` }
  const reads = await roleAllows({ organizationId: organization.id, role: updated.role, permissions: { members: ['read'] } })
  return { to: reads ? `${base}/team` : accountAvailabilityPath(organization.id) }
}
