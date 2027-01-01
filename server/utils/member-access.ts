import { listingGrantSql } from '~/server/domain/listing-access'
import { bookingAssignedMemberSql, bookingTakerConflictSql, taskBookingIdSql } from '~/server/utils/provider-allocation'
import { PERSONAL_BOOKING_KINDS } from '~/shared/product-kinds'
import { BOOKABLE_PERSON_SQL } from '~/shared/member-scheduling'
import { assignedOperationsRoles, isOrganizationWideRole, roleMatchesSql, rolesAllowing, workspaceManagementRoles, workspaceOperationsRoles } from '~/utils/organization-access'
import { HTTPError } from 'nitro';
import { isRecord } from '~/server/utils/type-guards'

import { executeBatch, mergeStatements, queryFirst, withCte, type BatchQuery, type DbClient } from '~/server/db'
import { getOrgAdapter, hasPermission } from 'better-auth/plugins'
import { parsePhoneOrThrow } from '~/utils/phone'
import { oncePerRequest } from '~/server/utils/request-scope'
import { organizationEventQuery } from '~/server/utils/organization-events'
import { publishAccessInvalidation, type GuestInboxPublicationEnv } from '~/server/cloudflare/guest-inbox-events'
import { changedTaskIds, publishChangedJobs, publishEvent, type EventsEnv } from '~/server/events'
import { AIRBNB_SUPPORT_CONVERSATION_SQL, departedParticipantsQuery, guestConversationMemberSql, type ConversationRow } from '~/server/domain/conversations'
import type { H3Event } from 'nitro'
import type { CloudflareEnv, organizationOptions } from '~/server/utils/auth'
import type { OrganizationPermissions } from '~/utils/organization-access'

// Better Auth owns membership and roles. Service and appointment access
// narrows those permissions using the saved provider assignment below.

/**
 * A membership this request actually resolved: one lookup keyed by
 * (organizationId, userId) that produced these fields together.
 *
 * The brand is what makes that a fact rather than a convention. Only the
 * resolvers in this module mint one, so `organizationId` and `role` cannot
 * come from different places — which is precisely the mistake the scope checks
 * below can no longer catch now that they trust `role` instead of re-reading
 * the member row.
 */
declare const resolvedMembership: unique symbol
export interface ResolvedMembership {
  readonly [resolvedMembership]: true
  readonly userId: string
  readonly organizationId: string
  readonly memberId: string
  readonly role: string
}

/** The one place a ResolvedMembership is made. Not exported. */
function resolvedMembershipOf<T extends { userId: string; organizationId: string; memberId: string; role: string }>(fields: T): T & ResolvedMembership {
  return fields as T & ResolvedMembership
}

/**
 * Who is asking, about which tenant.
 *
 * `userId`, `role` and `organizationId` are not writable by the caller: they
 * are read off a ResolvedMembership, so the scope checks can trust that `role`
 * belongs to `organizationId` without reading the member row back.
 *
 * The tenant is the organization the membership resolved against. It used to
 * also carry a `organizationId` the caller supplied separately, which is how a request
 * could authorize against one tenant and then read another.
 */
export interface MemberAccessPrincipal {
  readonly [resolvedMembership]: true
  readonly env: CloudflareEnv
  // The authenticated user, not the member row id.
  readonly userId: string
  readonly memberId: string
  readonly role: string
  readonly organizationId: string
  // The request this principal was minted for, when there is one. Only used to
  // memoize the membership reads the scope checks share; absent for scheduled work.
  readonly event?: H3Event
}

export function memberAccessPrincipal(
  membership: ResolvedMembership,
  input: { env: CloudflareEnv; event?: H3Event },
): MemberAccessPrincipal {
  return {
    env: input.env,
    userId: membership.userId,
    memberId: membership.memberId,
    role: membership.role,
    organizationId: membership.organizationId,
    event: input.event,
  } as MemberAccessPrincipal
}

/** A statement in the caller's own batch has already joined this live Better Auth member row (the conversation seat, the host calendar). */
export function joinedMemberPrincipal(
  membership: { userId: string; organizationId: string; memberId: string; role: string },
  input: { env: CloudflareEnv; event?: H3Event },
): MemberAccessPrincipal {
  return memberAccessPrincipal(resolvedMembershipOf(membership), input)
}

export async function resolveMemberId(
  input: { organizationId: string; userId: string; env: CloudflareEnv },
): Promise<string | null> {
  if (!input.env) {
    throw new Error('resolveMemberId requires CloudflareEnv so Better Auth can resolve organization membership')
  }
  const orgAdapter = await organizationAdapter(input.env)
  const member = await orgAdapter.findMemberByOrgId({
    userId: input.userId,
    organizationId: input.organizationId,
  })
  return member?.id ?? null
}

export async function findLocation(
  db: DbClient,
  input: { organizationId: string; locationId: string },
): Promise<{ id: string } | null> {
  return await queryFirst<{ id: string }>(db, `
    SELECT id FROM business_locations
    WHERE id = ? AND organization_id = ?
    LIMIT 1
  `, [input.locationId, input.organizationId])
}

/** The organization's first owner, by when they joined: who a job goes to when nobody else does it. The one place this is looked up. */
export const organizationOwnerSql = (organizationSql: string, except?: string) =>
  `(SELECT owner.id FROM member owner WHERE owner.organizationId = ${organizationSql} AND ${roleMatchesSql('owner.role', ['owner'])}${except ? ` AND owner.id IS NOT ${except}` : ''} ORDER BY owner.createdAt, owner.id LIMIT 1)`

const PERSONAL_KINDS_SQL = PERSONAL_BOOKING_KINDS.map(kind => `'${kind}'`).join(', ')

/** A consultation or experience still to happen or under way. One that is over keeps the person who actually did it. */
export const upcomingPersonalBookingSql = (booking: string, at = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')") => `(${booking}.product_session_id IS NOT NULL AND ${booking}.status IN ('pending', 'confirmed')
  AND ${booking}.ends_at > ${at}
  AND EXISTS (SELECT 1 FROM products p WHERE p.id = ${booking}.product_id AND p.organization_id = ${booking}.organization_id AND p.kind IN (${PERSONAL_KINDS_SQL})))`

export const bookingPersonEligibleSql = (booking: string, recipient: string) => `EXISTS (
  SELECT 1 FROM member m JOIN user u ON u.id = m.userId
  JOIN products p ON p.id = ${booking}.product_id AND p.organization_id = ${booking}.organization_id
  LEFT JOIN member_scheduling ms ON ms.member_id = m.id AND ms.organization_id = m.organizationId
  WHERE m.id = ${recipient} AND m.organizationId = ${booking}.organization_id AND ${BOOKABLE_PERSON_SQL('p.kind')})`

/** Whether a handover's recipient can hold booking `booking` (a `bookingHandoversSql` row) and, given the bound `availability`, is free for it. */
export const bookingPersonCanTakeSql = (booking: string, handovers: string, availability?: string) =>
  `(${bookingPersonEligibleSql(booking, `${booking}.recipient`)}${availability ? ` AND NOT ${bookingTakerConflictSql(booking, `${booking}.recipient`, availability, handovers)}` : ''})`

/** Who an upcoming booking goes to when its person leaves: the offering's current person, or the workspace owner when that is the person leaving. */
export const bookingSuccessorSql = (booking: string) => `COALESCE((SELECT c.assigned_member_id FROM product_booking_configs c
    JOIN member m ON m.id = c.assigned_member_id AND m.organizationId = c.organization_id
    WHERE c.organization_id = ${booking}.organization_id AND c.product_id = ${booking}.product_id AND m.id IS NOT ${booking}.assigned_member_id),
  ${organizationOwnerSql(`${booking}.organization_id`, `${booking}.assigned_member_id`)})`

/** Who takes a departing member's consultation or experience: the member chosen for their work, or the workspace owner. */
const offeringSuccessorSql = (config: string, chosen: string) => `COALESCE(${chosen}, ${organizationOwnerSql(`${config}.organization_id`, `${config}.assigned_member_id`)})`

/**
 * Validate the same transfer before deleting a member, and again in the delete statement: every upcoming booking and every consultation or
 * experience they run goes to someone who can hold it.
 */
export function canHandOverBookingsSql(member: string, chosen: string, at?: string) {
  return `((${chosen} IS NULL OR EXISTS (SELECT 1 FROM member recipient
    WHERE recipient.id = ${chosen} AND recipient.organizationId = ${member}.organizationId AND recipient.id <> ${member}.id))
    AND NOT EXISTS (WITH handovers AS MATERIALIZED (${bookingHandoversSql(
      `b.organization_id = ${member}.organizationId AND b.assigned_member_id = ${member}.id`, chosen, at)})
      SELECT 1 FROM handovers h WHERE NOT ${bookingPersonCanTakeSql('h', 'handovers')})
    AND NOT EXISTS (SELECT 1 FROM (${offeringHandoversSql(`c.organization_id = ${member}.organizationId AND c.assigned_member_id = ${member}.id`, chosen)}) o
      WHERE o.on_sale AND NOT ${offeringPersonEligibleSql('o', 'o.recipient')}))`
}

export const bookingHandoversSql = (scope: string, chosen: string, at?: string) => `
  SELECT b.id, b.organization_id, b.product_id, b.product_session_id, b.assigned_member_id, b.starts_at, b.ends_at, b.timezone,
    COALESCE(${chosen}, ${bookingSuccessorSql('b')}) AS recipient
  FROM bookings b WHERE ${scope} AND ${upcomingPersonalBookingSql('b', at)}`

/** Who can run a departing member's offering: who can hold its bookings and, where they are booked in their own hours, has set working hours. */
export const offeringPersonEligibleSql = (offering: string, recipient: string) => `(${bookingPersonEligibleSql(offering, recipient)}
  AND (${offering}.scheduling_mode <> 'provider' OR EXISTS (SELECT 1 FROM member_scheduling hours
    WHERE hours.member_id = ${recipient} AND hours.organization_id = ${offering}.organization_id AND hours.timezone IS NOT NULL)))`

/**
 * The consultations and experiences a departing member runs (`c` is their booking config), each with who takes it. One on sale must
 * go to someone who can run it; a draft goes to them when they can, and is otherwise left for the business to assign.
 */
export const offeringHandoversSql = (scope: string, chosen: string) => `
  SELECT c.organization_id, c.product_id, c.assigned_member_id, c.scheduling_mode, ${offeringSuccessorSql('c', chosen)} AS recipient,
    EXISTS (SELECT 1 FROM products p JOIN product_publications pub ON pub.organization_id = p.organization_id AND pub.product_id = p.id AND pub.published = 1
      WHERE p.id = c.product_id AND p.organization_id = c.organization_id AND p.active = 1) AS on_sale
  FROM product_booking_configs c
  WHERE ${scope} AND EXISTS (SELECT 1 FROM products p WHERE p.id = c.product_id AND p.organization_id = c.organization_id AND p.kind IN (${PERSONAL_KINDS_SQL}))`

/** The bookings a responsibility batch gave to someone else, as its booking statements return them. */
export function handedBookings(batch: readonly D1Result[]): Array<{ booking_id: string; to_member_id: string; version: number }> {
  return batch.flatMap(result => result.results.flatMap(row => isRecord(row) && typeof row.handed_booking_id === 'string' && typeof row.handed_to === 'string'
    ? [{ booking_id: row.handed_booking_id, to_member_id: row.handed_to, version: Number(row.handed_version) }] : []))
}

/** The person each handed-over booking now sits with is told, as an accepted change of person tells them. */
export async function publishBookingHandovers(env: EventsEnv, organizationId: string, handed: ReturnType<typeof handedBookings>, from: { id: string; name: string } | null) {
  for (const booking of handed) {
    await publishEvent(env, { type: 'booking.handover', organization_id: organizationId, booking_id: booking.booking_id, version: booking.version,
      from_member_id: from?.id ?? null, from_name: from?.name ?? null, to_member_id: booking.to_member_id })
  }
}

export { isOrganizationWideRole } from '~/utils/organization-access'

/**
 * What a role may do, answered by Better Auth.
 *
 * `utils/organization-access.ts` declares the statements and the two roles,
 * and the plugin is configured with them (`organizationOptions.ac/roles`), so
 * this is the repository's one description of what each role can reach. It used
 * to be reached only by billing; everything else re-decided the same question
 * by hand — `role === 'owner' || role === 'admin'`, an MCP rank ladder, and a
 * list of dashboard route strings, three answers that could drift from the
 * matrix and from each other.
 *
 * `hasPermission` evaluates the role's statements in memory. It reads the
 * database only under `dynamicAccessControl`, which is off here, so this costs
 * no round trip.
 *
 * This answers "may this role do X at all"; resource guards then check its row.
 */
export type { OrganizationPermissions }

export async function roleAllows(
  input: { organizationId: string; role: string; permissions: OrganizationPermissions },
): Promise<boolean> {
  const { organizationOptions: options } = await import('~/server/utils/auth')
  return await hasPermission({
    organizationId: input.organizationId,
    role: input.role,
    options,
    permissions: input.permissions,
  }, undefined as never)
}

export async function canManageGroups(access: Pick<MemberAccessPrincipal, 'organizationId' | 'role'>): Promise<boolean> {
  return await roleAllows({ ...access, permissions: { member: ['update'] } })
}

export async function conversationGroupCapabilities(access: Pick<MemberAccessPrincipal, 'organizationId' | 'role' | 'userId'> | null, thread: ConversationRow) {
  const mutableGroup = access !== null && thread.kind === 'team' && thread.is_group === 1 && !thread.booking_id && !thread.location_id
  return {
    can_manage_participants: mutableGroup && (thread.created_by_user_id === access.userId || await canManageGroups(access)),
    can_leave: mutableGroup,
  }
}

export async function assertRoleAllows(
  input: { organizationId: string; role: string; permissions: OrganizationPermissions; message?: string },
): Promise<void> {
  if (await roleAllows(input)) return
  throw new HTTPError({ statusCode: 403, message: input.message ?? 'Access denied', data: { code: 'FORBIDDEN', field: 'permissions' } })
}

// All surfaces use the provider adapter with the configured organization options.
export type OrganizationAdapter = ReturnType<typeof getOrgAdapter<typeof organizationOptions>>

export async function organizationAdapter(env: CloudflareEnv): Promise<OrganizationAdapter> {
  const { createAuth, organizationOptions: options } = await import('~/server/utils/auth')
  const auth = createAuth(env)
  const context = await auth.$context
  return getOrgAdapter(context as unknown as Parameters<typeof getOrgAdapter>[0], options)
}

/**
 * The two Better Auth reads every membership resolution is made of, memoized
 * for the life of one request.
 *
 * A dashboard render resolves the same membership twice: getDashboardContext
 * looks the organization up by slug, loadMemberOrganizationRow looks it up by id, and
 * each then reads the same member row for the same user. Neither can change
 * mid-request. Pass the event and the second resolution is free; without one
 * (scheduled jobs, tenant deletion) they read as before.
 */
export function organizationById(env: CloudflareEnv, id: string, event?: H3Event) {
  const read = async () => (await organizationAdapter(env)).findOrganizationById(id)
  return event ? oncePerRequest(event, `organization:${id}`, read) : read()
}

export function organizationBySlug(env: CloudflareEnv, slug: string, event?: H3Event) {
  const read = async () => (await organizationAdapter(env)).findOrganizationBySlug(slug)
  return event ? oncePerRequest(event, `organization-slug:${slug}`, read) : read()
}

function membershipRow(env: CloudflareEnv, input: { organizationId: string; userId: string }, event?: H3Event) {
  const read = async () => (await organizationAdapter(env)).findMemberByOrgId(input)
  return event ? oncePerRequest(event, `membership:${input.organizationId}:${input.userId}`, read) : read()
}

export async function resolveOrganizationMembership(
  env: CloudflareEnv,
  input: { organizationId: string; userId: string },
  event?: H3Event,
): Promise<(ResolvedMembership & { organizationSlug: string; organizationName: string }) | null> {
  const [member, organization] = await Promise.all([
    membershipRow(env, input, event),
    organizationById(env, input.organizationId, event),
  ])
  if (!member || !organization) return null
  return resolvedMembershipOf({
    userId: input.userId,
    organizationId: input.organizationId,
    role: member.role,
    memberId: member.id,
    organizationSlug: organization.slug,
    organizationName: organization.name,
  })
}

/**
 * The membership alone, for a caller that already has an organization id but no
 * proof the asker belongs to it — an SSR data loader reading the id off the
 * rendered payload, an OAuth callback reading it out of its own state.
 *
 * One read. resolveOrganizationMembership and resolveUserOrganization also
 * fetch the organization row for its name and slug; a caller that only needs to
 * authorize does not.
 */
export async function resolveMembership(
  env: CloudflareEnv,
  input: { organizationId: string; userId: string },
  event?: H3Event,
): Promise<ResolvedMembership | null> {
  const member = await membershipRow(env, input, event)
  if (!member) return null
  return resolvedMembershipOf({
    userId: input.userId,
    organizationId: input.organizationId,
    role: member.role,
    memberId: member.id,
  })
}

export async function resolveUserOrganization(
  env: CloudflareEnv,
  input: { userId: string; organizationId?: string | null; organizationSlug?: string | null },
  event?: H3Event,
): Promise<(ResolvedMembership & {
  id: string
  name: string
  slug: string
}) | null> {
  const organization = input.organizationId
    ? await organizationById(env, input.organizationId, event)
    : input.organizationSlug
      ? await organizationBySlug(env, input.organizationSlug, event)
      : null
  if (!organization) return null
  const member = await membershipRow(env, { userId: input.userId, organizationId: organization.id }, event)
  if (!member) return null
  return resolvedMembershipOf({
    userId: input.userId,
    organizationId: organization.id,
    id: organization.id,
    name: organization.name,
    slug: organization.slug,
    role: member.role,
    memberId: member.id,
  })
}

/**
 * Every member of a business with their user, oldest first, as Better Auth's organization adapter lists them (listMembers, every page): its
 * member and user rows, read here as one statement so a screen's batch can carry it. A read only; Better Auth writes memberships.
 */
export function organizationMembersQuery(organization: BatchQuery): BatchQuery {
  return { query: `SELECT m.id, m.userId, m.role, u.id AS user_id, u.name, u.email, u.image FROM member m JOIN user u ON u.id = m.userId
    WHERE m.organizationId = ${organization.query} ORDER BY m.createdAt, m.id`, params: organization.params ?? [] }
}

export interface OrganizationMemberRow { id: string; userId: string; role: string; user: { id: string; name: string; email: string; image: string | null } }

export function organizationMembersFrom(result: D1Result): OrganizationMemberRow[] {
  return (result.results as Array<{ id: string; userId: string; role: string; user_id: string; name: string; email: string; image: string | null }>)
    .map(({ user_id, name, email, image, ...member }) => ({ ...member, user: { id: user_id, name, email, image } }))
}

export async function listOrganizationMembers(db: DbClient, organizationId: string): Promise<OrganizationMemberRow[]> {
  const [result] = await executeBatch(db, [organizationMembersQuery({ query: '?', params: [organizationId] })], { operation: 'Read the members' })
  return organizationMembersFrom(result!)
}

/**
 * The person internal alerts go to, as an identity rather than just an address.
 *
 * The user id comes back with the email because a notification preference is
 * per person (user_notification_preferences), so the sender needs to know whose
 * preference applies, not only where to post the message.
 */
/**
 * Everyone this tenant's internal alerts may go to, as identities.
 *
 * One list for both channels. This used to pick a single owner/admin for email
 * — sorted so that an `@example.test` address lost a tie, a test concern
 * deciding who a real tenant hears from — while WhatsApp went to whatever
 * number was typed into a settings field. Two sources, two answers, and a
 * location's own people could be in neither.
 *
 * Who is the membership; whether, and over which channel, is each person's own
 * `user_notification_preferences`; where is their account email and their
 * verified phone. A member with no verified phone simply has no WhatsApp
 * address, which is not a failure and nothing to report.
 */
export interface OrganizationNotificationMember {
  userId: string
  email: string
  phone: string | null
  /** An owner or admin; anyone else receives an alert because it names them. */
  organizationWide: boolean
  formerAssignee: boolean
  conversation_id: string | null
  booking_id: string | null
}

export async function listOrganizationNotificationMembers(
  env: CloudflareEnv,
  organizationId: string,
  options: {
    /** Explicit previous/new provider notices. */
    includeMemberIds?: readonly string[]
    formerAssigneeMemberId?: string
    /** Operational notices about an assigned booking or location. */
    requestId?: string
    guestMessage?: boolean
    schedule?: { conversation_id: string; booking_id: string }
  } = {},
): Promise<OrganizationNotificationMember[]> {
  const queries = [organizationMembersQuery({ query: '?', params: [organizationId] })]
  // Keyed by user, not by member row: a duplicated membership must not become
  // a duplicated alert.
  const workspaceRoles = options.requestId ? workspaceOperationsRoles : workspaceManagementRoles
  const isWorkspaceRecipient = (role: string) => role.split(',').some(value => workspaceRoles.some(allowed => allowed === value.trim()))
  const byUserId = new Map<string, Omit<OrganizationNotificationMember, 'userId' | 'phone'>>()
  const included = new Set(options.guestMessage ? [] : options.includeMemberIds)
  const destinations = new Map<string, Pick<OrganizationNotificationMember, 'conversation_id' | 'booking_id'>>()
  const conversationId = options.schedule?.conversation_id ?? options.requestId
  if (conversationId) {
    const scope = assignedGuestThreadScope('c', { column: 'm.userId' })
    const canReadThread = guestConversationMemberSql('c', 'm')
    queries.push({ query: `
      SELECT m.id, ${options.guestMessage ? canReadThread : options.requestId ? scope.sql : '0'} AS included,
        CASE WHEN ${canReadThread} THEN c.id END AS conversation_id,
        CASE WHEN c.kind = 'booking' AND NOT ${AIRBNB_SUPPORT_CONVERSATION_SQL('c')}
          ${options.schedule ? '' : `AND ${canReadThread}`}
          AND ${conversationBookingDetailsSql('b', 'm.id', 'm.role')} THEN b.id END AS booking_id
      FROM conversations c LEFT JOIN member m ON m.organizationId = c.organization_id
      LEFT JOIN bookings b ON b.id = c.booking_id AND b.organization_id = c.organization_id
      WHERE c.organization_id = ? AND c.id = ?
        ${options.schedule ? "AND c.kind = 'booking' AND b.id = ?" : ''}`,
      params: [organizationId, conversationId, ...options.schedule ? [options.schedule.booking_id] : []],
    })
  } else if (options.guestMessage) throw new Error('Guest message notifications require a conversation')
  const [membersResult, conversationResult] = await executeBatch(env.DB, queries, { operation: 'Read notification recipients' })
  if (options.schedule && !conversationResult?.results.length) {
    throw new Error(`Booking ${options.schedule.booking_id} has no notification conversation ${conversationId}`)
  }
  if (conversationResult) {
    const recipients = conversationResult.results as Array<{ id: string | null; included: number | null; conversation_id: string | null; booking_id: string | null }>
    for (const recipient of recipients) {
      if (recipient.id === null) continue
      if (recipient.included) included.add(recipient.id)
      destinations.set(recipient.id, recipient)
    }
  }
  for (const member of organizationMembersFrom(membersResult!)) {
    if (!included.has(member.id) && (options.guestMessage || !isWorkspaceRecipient(member.role))) continue
    const previous = byUserId.get(member.user.id)
    const destination = destinations.get(member.id)
    byUserId.set(member.user.id, { email: member.user.email,
      organizationWide: isWorkspaceRecipient(member.role) || previous?.organizationWide === true,
      formerAssignee: member.id === options.formerAssigneeMemberId || previous?.formerAssignee === true,
      conversation_id: destination?.conversation_id ?? previous?.conversation_id ?? null,
      booking_id: destination?.booking_id ?? previous?.booking_id ?? null })
  }
  if (byUserId.size === 0) return []

  // listMembers carries only the identity columns Better Auth shows next to a
  // member, so the verified phone is read from the user model through the same
  // adapter that owns it. Reading `member.user.phoneNumber` silently produced
  // undefined for everyone, which is a tenant hearing nothing on WhatsApp.
  const { createAuth } = await import('~/server/utils/auth')
  const auth = createAuth(env)
  const context = await auth.$context
  const ids = [...byUserId.keys()]
  const rows = await context.adapter.findMany<Pick<typeof auth.$Infer.Session.user, 'id' | 'phoneNumber' | 'phoneNumberVerified'>>({
    model: 'user',
    where: [{ field: 'id', operator: 'in', value: ids }],
    select: ['id', 'phoneNumber', 'phoneNumberVerified'],
    limit: ids.length,
  })
  const usersById = new Map(rows.map(row => [row.id, row]))

  return ids.map(id => {
    const user = usersById.get(id)
    if (!user) throw new Error(`Better Auth user ${id} is missing for an organization notification member`)
    return { userId: id, ...byUserId.get(id)!, phone: user.phoneNumber && user.phoneNumberVerified ? user.phoneNumber : null }
  })
}

export async function listUserOrganizations(env: CloudflareEnv, userId: string) {
  const adapter = await organizationAdapter(env)
  return await adapter.listOrganizations(userId)
}

export async function findOrganizationById(env: CloudflareEnv, organizationId: string) {
  return await organizationAdapter(env).then(adapter => adapter.findOrganizationById(organizationId))
}

/**
 * Organization-wide management access.
 *
 * Authorization is the Better Auth organization role (owner or admin).
 */
export async function assertOrganizationWideAccess(_db: DbClient, input: MemberAccessPrincipal): Promise<void> {
  if (isOrganizationWideRole(input.role)) return
  throw new HTTPError({ statusCode: 404, message: 'Not found or access denied' })
}

/**
 * Validate the effective responsible member against Better Auth's own rows.
 * Only a member the patch names is checked: one the edit carries from
 * `current` is not re-checked, so an unrelated edit still saves after its
 * member has left, and reconcileResponsibilities releases that member.
 */
export async function assertResponsibleMember(db: DbClient, organizationId: string, patch: { assigned_member_id?: unknown }, current: string | null = null, found?: boolean): Promise<string | null> {
  const memberId = patch.assigned_member_id === undefined ? current : patch.assigned_member_id
  if (memberId !== null && (typeof memberId !== 'string' || !memberId.trim())) throw new HTTPError({ statusCode: 422, message: 'Choose a current member of this workspace, or leave responsibility unassigned', data: { code: 'INVALID_RESPONSIBILITY', field: 'assigned_member_id' } })
  if (patch.assigned_member_id !== undefined && memberId !== null
    && !(found ?? await queryFirst(db, 'SELECT id FROM member WHERE organizationId = ? AND id = ?', [organizationId, memberId]))) {
    throw new HTTPError({ statusCode: 422, message: 'The responsible member must belong to this organization', data: { code: 'INVALID_RESPONSIBILITY', field: 'assigned_member_id' } })
  }
  return memberId as string | null
}

/** Move upcoming bookings, then hand on the departed member's consultations and experiences and release the rest of their offerings and open work. */
export function departedResponsibilityQueries(organizationId: string, now: string, departure?: { from: string; to?: string; guard: BatchQuery }): BatchQuery[] {
  const repairer = roleMatchesSql('m.role', [...workspaceManagementRoles, 'maintenance'])
  const targets = [
    { table: 'bookings', key: 'id', scope: `AND ${upcomingPersonalBookingSql('r', '(SELECT at FROM input)')}`,
      released: `COALESCE((SELECT recipient FROM input), ${bookingSuccessorSql('r')})`, stamp: ', version = version + 1' },
    // A consultation or experience goes with the bookings, to whoever can hold it; any other offering's operational responsibility ends.
    { table: 'product_booking_configs', key: 'product_id', scope: '', stamp: ", updated_by = 'system'",
      released: `CASE WHEN EXISTS (SELECT 1 FROM products p WHERE p.id = r.product_id AND p.organization_id = r.organization_id AND p.kind IN (${PERSONAL_KINDS_SQL}))
        AND ${offeringPersonEligibleSql('r', offeringSuccessorSql('r', '(SELECT recipient FROM input)'))} THEN ${offeringSuccessorSql('r', '(SELECT recipient FROM input)')} END` },
    { table: 'tasks', key: 'id', scope: "AND r.status = 'open'", stamp: ', version = version + 1',
      released: `COALESCE((SELECT b.assigned_member_id FROM bookings b
        WHERE b.id = ${taskBookingIdSql('r')} AND b.organization_id = r.organization_id AND ${upcomingPersonalBookingSql('b', '(SELECT at FROM input)')}),
        CASE WHEN r.kind IN ('turnover', 'maintenance') THEN ${organizationOwnerSql('r.organization_id')} END)` },
  ] as const
  return targets.flatMap(({ table, key, scope, released, stamp }) => {
    const affected = {
      query: `WITH input(org, departing, recipient, at) AS (VALUES (?, ?, ?, ?))
        SELECT r.${key} AS resource_id, r.assigned_member_id AS prior, ${released} AS successor FROM ${table} r, input
        WHERE r.organization_id = input.org AND r.assigned_member_id IS NOT NULL ${scope}
          AND (input.departing IS NULL OR r.assigned_member_id = input.departing)
          ${departure ? `AND (${departure.guard.query})` : ''}
          AND NOT EXISTS (SELECT 1 FROM member m WHERE m.id = r.assigned_member_id AND m.organizationId = r.organization_id
            ${table === 'tasks' && !departure ? `AND (r.kind <> 'maintenance' OR ${repairer})` : ''})
          ${table === 'bookings' ? `AND ${bookingPersonEligibleSql('r', released)}` : ''}`,
      params: [organizationId, departure?.from ?? null, departure?.to ?? null, now, ...(departure?.guard.params ?? [])],
    }
    return [organizationEventQuery({ organizationId, eventType: 'member.access_scope_revoked', entityType: table,
      rows: { source: affected, entityId: 'resource_id', beforeState: "json_object('assigned_member_id', prior)", afterState: "json_object('assigned_member_id', successor)" },
    }), {
      query: `WITH affected AS MATERIALIZED (${affected.query})
        UPDATE ${table} AS r SET assigned_member_id = a.successor, updated_at = ?${stamp}
        FROM affected a WHERE r.organization_id = ? AND r.${key} = a.resource_id
        ${table === 'tasks' ? 'RETURNING id AS changed_task_id' : table === 'bookings' ? 'RETURNING id AS handed_booking_id, assigned_member_id AS handed_to, version AS handed_version' : ''}`,
      params: [...affected.params, now, organizationId],
    }]
  })
}

export async function reconcileResponsibilities(env: GuestInboxPublicationEnv & EventsEnv, db: DbClient, { organizationId }: { organizationId: string }): Promise<void> {
  const results = await executeBatch(db, [
    ...departedResponsibilityQueries(organizationId, new Date().toISOString()),
    departedParticipantsQuery(organizationId),
  ], { operation: 'Reconcile departed responsibility targets' })
  await publishChangedJobs({ EVENTS: env.EVENTS }, organizationId, changedTaskIds(results))
  if (results.some(result => result.meta.changes > 0)) {
    await publishAccessInvalidation({ GUEST_INBOX_HUBS: env.GUEST_INBOX_HUBS }, { organizationId })
  }
  await publishBookingHandovers({ EVENTS: env.EVENTS }, organizationId, handedBookings(results), null)
}

/**
 * The viewer as SQL terms a statement reads: an organization, a user, their
 * member row and whether they are an owner or admin (isOrganizationWideRole).
 * BATCH_VIEWER reads them from the `viewer` row `withViewer` puts in front of a
 * statement, so a batch resolves the membership and its data in one round trip.
 * D1 plans the row's statement again at every `(SELECT … FROM viewer)`, so a
 * statement that reads the viewer often takes JOINED_VIEWER: `join` goes in
 * front of the first table of each SELECT whose terms it reads, and the terms,
 * and every subquery in that SELECT, read the joined row's columns.
 */
export interface ViewerTerms { organization: string; user: string; member: string; organizationWide: string; role?: string; join?: string }
export const BATCH_VIEWER = {
  organization: '(SELECT organization_id FROM viewer)', user: '(SELECT user_id FROM viewer)',
  member: '(SELECT member_id FROM viewer)', role: '(SELECT role FROM viewer)', organizationWide: '(SELECT organization_wide FROM viewer)',
} satisfies ViewerTerms
export const JOINED_VIEWER = {
  organization: 'viewer.organization_id', user: 'viewer.user_id', member: 'viewer.member_id', role: 'viewer.role', organizationWide: 'viewer.organization_wide',
  join: 'viewer CROSS JOIN ',
} satisfies ViewerTerms

/** A membership as its own statement, and `viewer`: the row a statement beside it reads, with only the columns such statements read. */
export type MembershipQuery = BatchQuery & { viewer?: BatchQuery }

function membershipQuery(field: 'slug' | 'id', value: string | BatchQuery, userId: string | BatchQuery): MembershipQuery {
  const user = typeof userId === 'string' ? { query: '?', params: [userId] } : userId
  const target = typeof value === 'string' ? { query: '?', params: [value] } : value
  const read = (columns: string): BatchQuery => ({
    query: `SELECT ${columns}
      FROM organization o JOIN member m ON m.organizationId = o.id AND m.userId = ${user.query} WHERE o.${field} = ${target.query}`,
    params: [...user.params ?? [], ...target.params ?? []],
  })
  const organizationWide = `${roleMatchesSql('m.role', workspaceOperationsRoles)} AS organization_wide`
  // Each column of `viewer` is planned again wherever a statement reads the row.
  return { ...read(`o.id AS organization_id, o.name, o.slug, m.id AS member_id, m.userId AS user_id, m.role,
        ${organizationWide}, o.theme_id, o.vertical, o.subdomain, (SELECT domain FROM organization_domains WHERE organization_id = o.id AND role = 'canonical' AND status = 'active' AND type = 'custom') AS custom_domain,
        (SELECT 'https://' || domain FROM organization_domains WHERE organization_id = o.id AND role = 'canonical' AND status = 'active') AS public_url,
        o.status, o.onboarding_status, o.default_currency, o.timezone`),
  viewer: read(`o.id AS organization_id, m.id AS member_id, m.userId AS user_id, m.role, ${organizationWide}, o.vertical, o.subdomain, o.status, o.default_currency`) }
}

/** The viewer's current Better Auth membership and the tenant it names. */
export function membershipBySlugQuery(slug: string, userId: string | BatchQuery): MembershipQuery {
  return membershipQuery('slug', slug, userId)
}

export function membershipByIdQuery(id: string | BatchQuery, userId: string | BatchQuery): MembershipQuery {
  return membershipQuery('id', id, userId)
}

export function joinedMembership(row: { organization_id: string; member_id: string; user_id: string; role: string }): ResolvedMembership {
  return resolvedMembershipOf({ organizationId: row.organization_id, memberId: row.member_id, userId: row.user_id, role: row.role })
}

/** A statement that reads BATCH_VIEWER, with the membership row it reads in front: materialized, so it is read once rather than planned again at
 * every reference to it. */
export function withViewer(membership: MembershipQuery, statement: BatchQuery): BatchQuery {
  return withCte('viewer', membership.viewer ?? membership, statement, true)
}

/**
 * Statements that read BATCH_VIEWER or JOINED_VIEWER, as one statement. Their viewer is one row beside them all, so each term is a column of it
 * rather than a `(SELECT … FROM viewer)` D1 plans at every place it stands. Someone who is not a member has no row to read back.
 */
export function mergeViewerStatements(membership: MembershipQuery, statements: BatchQuery[]) {
  const viewer = membership.viewer ?? membership
  return mergeStatements(null, statements.map(({ query, params }) => ({
    query: query.replace(/\(SELECT (\w+) FROM viewer\)/g, 'viewer.$1').replaceAll(JOINED_VIEWER.join, ''), params,
  })), [{ query: `viewer AS MATERIALIZED (${viewer.query})`, params: viewer.params }], ['viewer'])
}

export function assignedMemberSql(alias: string, userSql = '?', assignedMember = `${alias}.assigned_member_id`): string {
  return `EXISTS (SELECT 1 FROM member assigned
    WHERE assigned.id = ${assignedMember} AND assigned.organizationId = ${alias}.organization_id AND assigned.userId = ${userSql})`
}

/**
 * A member handles a location's guests when they handle a bookable product
 * offered there: its tables, its classes, its consultations. Responsibility is
 * the product's, never a column on the place.
 */
export function locationMemberSql(organizationSql: string, locationSql: string, userSql = '?'): string {
  return `EXISTS (SELECT 1 FROM product_locations pl CROSS JOIN product_booking_configs c ON c.organization_id = pl.organization_id AND c.product_id = pl.product_id
      CROSS JOIN member assigned ON assigned.id = c.assigned_member_id AND assigned.organizationId = c.organization_id AND assigned.userId = ${userSql}
    WHERE pl.organization_id = ${organizationSql} AND pl.location_id = ${locationSql})`
}

/** The offering's responsibility, using the same member matching. */
function assignedServiceSql(user: string) {
  return `(p.kind = 'service' OR p.kind = 'experience' OR p.kind = 'table') AND EXISTS (
  SELECT 1 FROM product_booking_configs c
  WHERE c.organization_id = p.organization_id AND c.product_id = p.id
    AND ${assignedMemberSql('c', user)}
)`
}

export const ASSIGNED_SERVICE_SQL = assignedServiceSql('?')

export type OfferingReadScope = string | { user: string; unrestricted: string }

export function assignedOfferingCondition(scope: OfferingReadScope) {
  return typeof scope === 'string'
    ? { sql: ASSIGNED_SERVICE_SQL, params: [scope], unrestricted: '0' }
    : { sql: assignedServiceSql(scope.user), params: [], unrestricted: scope.unrestricted }
}

export async function assertProductAccess(db: DbClient, input: MemberAccessPrincipal & { productId: string; patch?: Record<string, unknown> }): Promise<void> {
  if (await roleAllows({ ...input, permissions: { products: ['update'] } })) return
  await assertRoleAllows({ ...input, permissions: { products: ['assigned'] } })
  const assigned = await queryFirst<{ kind: string; scheduling_mode: string; assigned_member_id: string | null; held_online: number }>(db, `SELECT p.kind, c.scheduling_mode, c.assigned_member_id, c.held_online
    FROM products p JOIN product_booking_configs c ON c.product_id = p.id AND c.organization_id = p.organization_id
    WHERE p.organization_id = ? AND p.id = ? AND (${ASSIGNED_SERVICE_SQL})`, [input.organizationId, input.productId, input.userId])
  if (!assigned) throw new HTTPError({ statusCode: 404, message: 'Offering not found or access denied', data: { code: 'PRODUCT_NOT_FOUND', field: 'product_id' } })
  if (input.patch?.kind !== undefined && input.patch.kind !== assigned.kind) throw new HTTPError({ statusCode: 403, message: 'Offering kind requires admin access', data: { code: 'FORBIDDEN', field: 'kind' } })
  const booking = input.patch?.booking && typeof input.patch.booking === 'object' ? input.patch.booking as Record<string, unknown> : input.patch
  for (const field of ['scheduling_mode', 'assigned_member_id', 'held_online']) {
    if (booking?.[field] !== undefined && booking[field] !== (field === 'held_online' ? assigned[field as keyof typeof assigned] === 1 : assigned[field as keyof typeof assigned])) throw new HTTPError({ statusCode: 403, message: 'Offering assignment requires admin access', data: { code: 'FORBIDDEN', field: input.patch?.booking !== undefined ? `booking.${field}` : field } })
  }
  if (input.patch?.booking !== undefined) throw new HTTPError({ statusCode: 403, message: 'Offering creation requires admin access; edit saved booking settings and schedule separately', data: { code: 'FORBIDDEN', field: 'booking' } })
}

/**
 * Scope for operational records such as the agenda and booking work.
 * Guest chat uses the messaging permission and its own audience.
 */
export function assignedGuestThreadScope(alias: string, user: string | { /** Trusted query column, never request input. */ column: string }): { sql: string; params: string[] } {
  const userSql = typeof user === 'string' ? '?' : user.column
  const sql = `((${alias}.kind = 'booking' AND EXISTS (SELECT 1 FROM bookings b
        LEFT JOIN products booked ON booked.organization_id = b.organization_id AND booked.id = b.product_id
        LEFT JOIN product_booking_configs c ON c.organization_id = b.organization_id AND c.product_id = b.product_id
        CROSS JOIN member assigned ON assigned.id = ${bookingAssignedMemberSql('b', 'c.assigned_member_id', 'booked.kind')}
          AND assigned.organizationId = b.organization_id AND assigned.userId = ${userSql}
        WHERE b.id = ${alias}.booking_id AND b.organization_id = ${alias}.organization_id AND b.product_session_id IS NOT NULL))
      OR (${alias}.kind = 'contact' AND ${alias}.location_id IS NOT NULL AND ${locationMemberSql(`${alias}.organization_id`, `${alias}.location_id`, userSql)}))`
  return { sql, params: typeof user === 'string' ? Array(sql.match(/\?/g)?.length ?? 0).fill(user) : [] }
}

/** Workspace operators see all bookings; other members see the bookings assigned or granted to them. */
export async function bookingOperationsScope(input: Pick<MemberAccessPrincipal, 'organizationId' | 'role'>): Promise<'manage' | 'assigned' | null> {
  if (await roleAllows({ ...input, permissions: { operations: ['update'] } })) return 'manage'
  return (await roleAllows({ ...input, permissions: { operations: ['assigned'] } })
    || await roleAllows({ ...input, permissions: { operations: ['listing_calendar'] } })) ? 'assigned' : null
}

/** A booking operation follows the assignee or an explicit listing grant. */
export function bookingListingScopeSql(organization: string, product: string, member: string, role: string, action: 'details' | 'update', booking?: string) {
  const assigned = booking ? bookingAssignedMemberSql(booking)
    : `(SELECT cfg.assigned_member_id FROM product_booking_configs cfg WHERE cfg.organization_id = ${organization} AND cfg.product_id = ${product})`
  return `((${roleMatchesSql(role, assignedOperationsRoles)} AND ${assigned} = ${member})
    OR ${listingGrantSql(organization, product, member, action, role)})`
}

/** The reservation a seated workspace member may read in their conversation. */
export function conversationBookingDetailsSql(booking: string, member: string, role: string) {
  return `(${roleMatchesSql(role, workspaceOperationsRoles)} OR ${bookingListingScopeSql(`${booking}.organization_id`, `${booking}.product_id`, member, role, 'details', booking)})`
}

/** The account record belongs to the buyer of both the booking and its conversation. */
export function ownConversationBookingSql(conversation: string, booking: string, user: string) {
  return `${booking}.owner = 'app' AND ${booking}.user_id = ${user} AND ${conversation}.user_id = ${user}`
}

export async function assertCanOperateBookingProduct(db: DbClient, principal: MemberAccessPrincipal, productId: string) {
  if (await roleAllows({ ...principal, permissions: { operations: ['update'] } })) return
  const product = await queryFirst(db, `SELECT 1 FROM products p JOIN member m ON m.organizationId = p.organization_id AND m.id = ?
    WHERE p.organization_id = ? AND p.id = ? AND ${bookingListingScopeSql('p.organization_id', 'p.id', 'm.id', 'm.role', 'update')}`,
  [principal.memberId, principal.organizationId, productId])
  if (!product) throw new HTTPError({ statusCode: 404, message: 'Offering not found or access denied', data: { code: 'PRODUCT_NOT_FOUND', field: 'product_id' } })
}

/** Booking operations follow the booking's responsibility and listing grants. */
export async function assertAssignedBookingAccess(db: DbClient, input: MemberAccessPrincipal & { bookingId: string; action?: 'read' | 'update' }): Promise<void> {
  if (await roleAllows({ ...input, permissions: { operations: ['update'] } })) return
  const action = input.action === 'update' ? 'update' : 'details'
  const assigned = await queryFirst(db, `SELECT 1 FROM bookings b JOIN member m ON m.organizationId = b.organization_id AND m.id = ?
    WHERE b.organization_id = ? AND b.id = ? AND ${bookingListingScopeSql('b.organization_id', 'b.product_id', 'm.id', 'm.role', action, 'b')}`,
  [input.memberId, input.organizationId, input.bookingId])
  if (!assigned) throw new HTTPError({ statusCode: 404, message: 'Conversation not found or access denied', data: { code: 'THREAD_NOT_FOUND', field: 'bookingId' } })
}

/** Whether this member may change the booking, and so its documents. */
export async function canUpdateBooking(db: DbClient, input: MemberAccessPrincipal & { bookingId: string }): Promise<boolean> {
  return assertAssignedBookingAccess(db, { ...input, action: 'update' }).then(() => true, (error: unknown) => {
    if (error instanceof HTTPError && error.statusCode === 404) return false
    throw error
  })
}

/** The location must belong to the tenant the caller authorized against; reaching it is an org-wide role or handling a product offered there. */
export async function assertLocationAccess(db: DbClient, input: MemberAccessPrincipal & { locationId: string; patch?: Record<string, unknown> }): Promise<void> {
  if (await roleAllows({ ...input, permissions: { locations: ['update'] } })) {
    const location = await findLocation(db, { organizationId: input.organizationId, locationId: input.locationId })
    if (!location) throw new HTTPError({ statusCode: 404, message: 'Resource not found', data: { code: 'LOCATION_NOT_FOUND', field: 'location_id' } })
    return
  }
  await assertRoleAllows({ ...input, permissions: { locations: ['assigned'] } })
  const assigned = await queryFirst<{ id: string }>(db, `SELECT bl.id FROM business_locations bl
    WHERE bl.organization_id = ? AND bl.id = ? AND ${locationMemberSql('bl.organization_id', 'bl.id')}`, [input.organizationId, input.locationId, input.userId])
  if (!assigned) throw new HTTPError({ statusCode: 404, message: 'Location not found or access denied', data: { code: 'LOCATION_NOT_FOUND', field: 'location_id' } })
}

export function locationAccessSql(viewer: ViewerTerms, alias: string) {
  const manages = roleMatchesSql(viewer.role!, rolesAllowing({ locations: ['update'] }))
  const assigned = roleMatchesSql(viewer.role!, rolesAllowing({ locations: ['assigned'] }))
  return `(${manages} OR (${assigned} AND ${locationMemberSql(`${alias}.organization_id`, `${alias}.id`, viewer.user)}))`
}

export function resourceLocationScopeSql(viewer: ViewerTerms, alias: string) {
  const wide = roleMatchesSql(viewer.role!, workspaceManagementRoles)
  return `((${alias}.location_id IS NULL AND ${wide}) OR EXISTS (
    SELECT 1 FROM business_locations bl WHERE bl.id = ${alias}.location_id
      AND bl.organization_id = ${alias}.organization_id AND ${locationAccessSql(viewer, 'bl')}
  ))`
}

/** A resource that may or may not belong to one location (e.g. a review row) — dispatches to assertOrganizationWideAccess when the row's own location_id is null, assertLocationAccess otherwise. Check the target row's location_id, never a caller-supplied param. Media authorization uses its placement owner instead. */
export async function assertResourceAccess(db: DbClient, input: MemberAccessPrincipal & { resourceLocationId: string | null }): Promise<void> {
  if (input.resourceLocationId === null) {
    return assertOrganizationWideAccess(db, input)
  }
  return assertLocationAccess(db, { ...input, locationId: input.resourceLocationId })
}

/**
 * Who, if anyone, may act on this tenant from this WhatsApp number.
 *
 * The number here is the one Meta reports as the sender of an inbound message,
 * never a number a tenant typed into a settings field. Outbound alerts resolve
 * the other way round — from the member to their own verified phone — so there
 * is no configured number left to authorize.
 *
 * Returns the user id rather than a bare boolean because the caller also has to
 * honour that person's own preferences, and resolving the number to an account
 * twice would be two implementations of one lookup.
 */
export interface WhatsAppSenderScope {
  organizationId: string
  env: CloudflareEnv
  phone: string
}

export async function resolveAuthorizedWhatsAppRecipient(
  _db: DbClient,
  input: WhatsAppSenderScope,
): Promise<{ userId: string } | null> {
  const { findVerifiedAuthUserByPhone } = await import('~/server/utils/auth')
  const user = await findVerifiedAuthUserByPhone(
    input.env,
    parsePhoneOrThrow(input.phone),
  )
  if (!user) return null
  const membership = await resolveOrganizationMembership(input.env, {
    organizationId: input.organizationId,
    userId: user.id,
  })
  if (!membership || !isOrganizationWideRole(membership.role)) return null
  return { userId: user.id }
}

export async function isAuthorizedWhatsAppRecipient(
  db: DbClient,
  input: WhatsAppSenderScope,
): Promise<boolean> {
  return (await resolveAuthorizedWhatsAppRecipient(db, input)) !== null
}
