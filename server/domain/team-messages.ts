import { PLATFORM_MESSAGE_AUTHOR_KIND, isPlatformMessageAuthor } from '~/shared/messages-contract'
import { HTTPError } from 'nitro'
import { d1JsonStringSet, executeBatch, queryAll, queryFirst, type BatchQuery, type DbClient } from '~/server/db'
import { announceContentReport, assertSameReport, contentReportId, contentReportInsert, reportReason, type ContentReport, type ContentReportEnv } from '~/server/domain/content-reports'
import { assertAssignedBookingAccess, assertLocationAccess, listOrganizationMembers, roleAllows, type MemberAccessPrincipal, type OrganizationMemberRow } from '~/server/utils/member-access'
import { creationRequestHash, isUniqueDedupeConflict, organizationEventQuery, readCreationRecord } from '~/server/utils/organization-events'
import { publishConversationEvent, publishDashboardInvalidation, type GuestInboxPublicationEnv } from '~/server/cloudflare/guest-inbox-events'
import type { JobFacts } from './guest-threads/presentation'
import { notifyTeamMessage, prepareTeamMessageNotification, type TeamMessageNotificationInput } from '~/server/utils/notifications'
import type { CloudflareEnv } from '~/server/utils/auth'
import type { MessageIdentity } from '~/shared/dashboard-invalidations'
import { getStay, stayAccessFor } from '~/server/domain/stays'
import { jobReminderText, type JobReminder, type JobSubject } from '~/server/domain/tasks'
import { appendMessage, messageDeliveryQuery, participantGuard, readThroughQuery, type ConversationGuard, type ConversationRow, type MessageRow } from '~/server/domain/conversations'
import { messagePhotoPlacements, messagePreview } from '~/server/domain/guest-threads/attachments'

/**
 * Team conversations: the organization's own members talking to each other,
 * optionally about one booking (a job's conversation) or one place. They are
 * conversations of kind `team` (server/domain/conversations.ts): a seat is a
 * conversation_participants row of the member's user, and the messages are
 * messages, so read positions, unread and archive are the conversation's
 * own. The dashboard, the native app and MCP call these functions.
 *
 * A current Better Auth member can start a conversation. A seat grants access.
 * Leaving the organization ends a person's seats
 * (conversations.ts `departedParticipantsQuery`), while what they wrote stays with their user id.
 */

type TeamEnv = CloudflareEnv & GuestInboxPublicationEnv

export interface TeamMember {
  member_id: string
  /** The member's user id: what participants and senders are named by. */
  id: string
  name: string
  email: string
  image: string | null
  role: string
}

export interface TeamParticipant {
  id: string
  member_id: string
  name: string
  image: string | null
}

export const MAX_BODY = 5000
const MAX_THREAD_MEMBERS = 50
const MAX_GROUP_NAME = 100
const ROLE_ORDER = new Map([['owner', 0], ['admin', 1]])

function fail(statusCode: number, code: string, message: string, field: string): never {
  throw new HTTPError({ statusCode, statusMessage: message, data: { code, field } })
}

/** A team message's key in the one message table: one per conversation and sender key. */
export const teamMessageKey = (threadId: string, key: string) => `team:${threadId}:${key}`

function requestKey(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) fail(400, 'MISSING_IDEMPOTENCY_KEY', 'An idempotency key is required', 'idempotency_key')
  if (value.trim().length > 200) fail(422, 'INVALID_IDEMPOTENCY_KEY', 'The idempotency key must be at most 200 characters', 'idempotency_key')
  return value.trim()
}

function groupName(value: unknown): string | null {
  if (value === null) return null
  if (typeof value !== 'string' || !value.trim() || value.trim().length > MAX_GROUP_NAME) {
    fail(422, 'INVALID_GROUP_NAME', `A group name must contain 1 to ${MAX_GROUP_NAME} characters, or be null`, 'name')
  }
  return value.trim()
}

const groupCreationKey = (access: MemberAccessPrincipal, key: string) => `team-group-create:${access.organizationId}:${access.userId}:${key}`

async function canManageGroups(access: Pick<MemberAccessPrincipal, 'organizationId' | 'role'>): Promise<boolean> {
  return await roleAllows({ ...access, permissions: { member: ['update'] } })
}

/** Every current member of the organization, owners and admins first. */
export async function listTeamMembers(env: CloudflareEnv, access: MemberAccessPrincipal): Promise<TeamMember[]> {
  return teamMembersFrom(await listOrganizationMembers(env.DB, access.organizationId))
}

/** The workspace's members as a team conversation offers them: owners and admins first, then by name. */
export function teamMembersFrom(members: OrganizationMemberRow[]): TeamMember[] {
  return members
    .map(member => ({ member_id: member.id, id: member.user.id, name: member.user.name, email: member.user.email, image: member.user.image ?? null, role: member.role }))
    .sort((left, right) => (ROLE_ORDER.get(left.role) ?? 99) - (ROLE_ORDER.get(right.role) ?? 99) || left.name.localeCompare(right.name))
}

/** The caller's seat in one team conversation of this organization. */
async function requireSeat(db: DbClient, access: MemberAccessPrincipal, threadId: string) {
  const guard = participantGuard('c', access.userId, 'member')
  const seat = await queryFirst<{ id: string }>(db, `SELECT c.id FROM conversations c
     WHERE c.organization_id = ? AND c.id = ? AND c.kind = 'team' AND ${guard.sql}`, [access.organizationId, threadId, ...guard.params])
  if (!seat) fail(404, 'TEAM_THREAD_NOT_FOUND', 'That conversation is not one of yours', 'conversation_id')
  return seat
}

async function publishThreadChanged(env: GuestInboxPublicationEnv, db: DbClient, threadId: string, type: 'MESSAGE_CREATE' | 'MESSAGE_UPDATE', committed: Record<string, string>, message?: MessageIdentity) {
  try {
    await publishConversationEvent(env, db, { conversationId: threadId, type, message })
  } catch (cause) {
    throw new HTTPError({ statusCode: 503, message: 'The change was saved, but open apps could not be told. Retry with the same request.',
      data: { code: 'DASHBOARD_PUBLICATION_FAILED', field: 'realtime', committed: true, conversation_id: threadId, ...committed }, cause })
  }
}

export async function conversationGroupCapabilities(access: Pick<MemberAccessPrincipal, 'organizationId' | 'role' | 'userId'> | null, thread: ConversationRow) {
  const mutableGroup = access !== null && thread.kind === 'team' && thread.is_group === 1 && !thread.booking_id && !thread.location_id
  return {
    can_manage_participants: mutableGroup && (thread.created_by_user_id === access.userId || await canManageGroups(access)),
    can_leave: mutableGroup,
  }
}

/** The seats a batch writes: each member's user, only while they are still a member. */
function seatQueries(organizationId: string, threadId: string, memberIds: readonly string[], now: string): BatchQuery[] {
  return memberIds.map(memberId => ({
    query: `INSERT INTO conversation_participants (conversation_id, organization_id, user_id, role, created_at)
      SELECT c.id, c.organization_id, m.userId, 'member', ? FROM conversations c JOIN member m ON m.organizationId = c.organization_id AND m.id = ?
       WHERE c.organization_id = ? AND c.id = ?
       ON CONFLICT (conversation_id, user_id) DO UPDATE SET role = 'member' WHERE conversation_participants.role IS NULL`,
    params: [now, memberId, organizationId, threadId],
  }))
}

/**
 * Direct and contextual conversations reuse their initial roster. A manually
 * created group has its own identity and replays only its creation request key.
 */
export interface TeamConversationInput {
  member_user_ids?: unknown
  booking_id?: unknown
  location_id?: unknown
  name?: unknown
  idempotency_key?: unknown
}

export async function createTeamThread(env: TeamEnv, db: DbClient, access: MemberAccessPrincipal, input: TeamConversationInput): Promise<{ id: string; created: boolean }> {
  const { member_user_ids: memberIds, booking_id: bookingId, location_id: locationId } = input
  if (!Array.isArray(memberIds) || memberIds.length === 0 || memberIds.length > MAX_THREAD_MEMBERS || memberIds.some(id => typeof id !== 'string' || !id)) {
    fail(422, 'INVALID_TEAM_MEMBERS', `member_user_ids must list 1 to ${MAX_THREAD_MEMBERS} member user ids`, 'member_user_ids')
  }
  if (bookingId !== undefined && (typeof bookingId !== 'string' || !bookingId)) fail(422, 'INVALID_BOOKING_ID', 'booking_id must name a booking', 'booking_id')
  if (locationId !== undefined && (typeof locationId !== 'string' || !locationId)) fail(422, 'INVALID_LOCATION_ID', 'location_id must name a location', 'location_id')
  const members = await listOrganizationMembers(env.DB, access.organizationId)
  const byUser = new Map(members.map(member => [member.user.id, member]))
  if (byUser.get(access.userId)?.id !== access.memberId) fail(404, 'ORGANIZATION_MEMBER_NOT_FOUND', 'Your workspace membership has ended', 'memberId')
  const others = [...new Set(memberIds as string[])].filter(id => id !== access.userId)
  if (!others.length) fail(422, 'TEAM_THREAD_MEMBERS_REQUIRED', 'Choose at least one other member', 'member_user_ids')
  if (others.length + 1 > MAX_THREAD_MEMBERS) fail(422, 'INVALID_TEAM_MEMBERS', `A conversation can have at most ${MAX_THREAD_MEMBERS} members including you`, 'member_user_ids')
  const isGroup = others.length >= 2 && bookingId === undefined && locationId === undefined
  if (!isGroup && input.name !== undefined) fail(422, 'TEAM_GROUP_REQUIRED', 'Only manually created internal groups can have a group name', 'name')
  const name = input.name === undefined ? null : groupName(input.name)
  const dedupeKey = isGroup ? groupCreationKey(access, requestKey(input.idempotency_key)) : null
  const requestHash = isGroup ? await creationRequestHash({ member_user_ids: [...others, access.userId].sort(), name }) : null
  if (dedupeKey) {
    // A committed creation survives later roster changes. Only the caller's
    // current membership and seat matter when finishing its publication.
    const replay = await readCreationRecord(db, dedupeKey)
    if (replay) {
      if (replay.requestHash !== requestHash) fail(409, 'IDEMPOTENCY_KEY_REUSED', 'This idempotency key belongs to a different group creation', 'idempotency_key')
      await requireSeat(db, access, replay.entityId)
      await publishThreadChanged(env, db, replay.entityId, 'MESSAGE_UPDATE', {})
      return { id: replay.entityId, created: false }
    }
  }
  const unknown = (memberIds as string[]).filter(id => !byUser.has(id))
  if (unknown.length) fail(422, 'INVALID_TEAM_MEMBERS', `Not members of this organization: ${unknown.join(', ')}`, 'member_user_ids')
  let subject: JobSubject | null = null
  if (typeof bookingId === 'string') {
    const booking = await queryFirst<{ nights: number }>(db, 'SELECT product_session_id IS NULL AS nights FROM bookings WHERE organization_id = ? AND id = ?', [access.organizationId, bookingId])
    if (!booking) fail(404, 'BOOKING_NOT_FOUND', 'That booking is not one you can see', 'booking_id')
    subject = { id: bookingId, unit: booking.nights === 1 ? 'nights' : 'slot' }
    try {
      // A stay is seen by who looks after its home; any other booking by who handles it.
      if (subject.unit === 'nights') await getStay(db, await stayAccessFor(access, true), bookingId)
      else await assertAssignedBookingAccess(db, { ...access, bookingId })
    } catch (error) {
      if (HTTPError.isError(error) && error.status === 404) fail(404, 'BOOKING_NOT_FOUND', 'That booking is not one you can see', 'booking_id')
      throw error
    }
  }
  if (typeof locationId === 'string') {
    try {
      await assertLocationAccess(db, { ...access, locationId })
    } catch (error) {
      if (HTTPError.isError(error) && error.status === 404) fail(404, 'LOCATION_NOT_FOUND', 'That location is not one you can see', 'location_id')
      throw error
    }
  }
  const seatIds = [access.memberId, ...others.map(id => byUser.get(id)!.id)]
  const participantsKey = dedupeKey ?? await threadParticipantsKey(subject, locationId as string | undefined ?? null, seatIds)
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  // A group key identifies this creation, never whichever people happen to
  // remain later. Direct/contextual starts keep their existing roster identity.
  const creationAudit = dedupeKey ? organizationEventQuery({ organizationId: access.organizationId, actorId: access.userId,
    eventType: 'team.group_created', entityType: 'team_thread', entityId: id, dedupeKey,
    metadata: { request_hash: requestHash },
  }) : null
  await executeBatch(db, [
    {
      query: `INSERT INTO conversations (id, organization_id, kind, booking_id, location_id, created_by_user_id, name, is_group, participants_key, last_message_at, created_at)
              SELECT ?, ?, 'team', ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM member WHERE id = ? AND organizationId = ? AND userId = ?)
                AND (SELECT COUNT(*) FROM member WHERE organizationId = ? AND id IN (SELECT value FROM json_each(?))) = ?
              ON CONFLICT (organization_id, participants_key) WHERE participants_key IS NOT NULL DO NOTHING`,
      params: [id, access.organizationId, subject?.id ?? null, locationId ?? null, access.userId, name, Number(isGroup), participantsKey, now, now,
        access.memberId, access.organizationId, access.userId, access.organizationId, d1JsonStringSet(seatIds), seatIds.length],
    },
    ...seatQueries(access.organizationId, id, seatIds, now),
    ...(creationAudit ? [{ query: creationAudit.query + ' WHERE EXISTS (SELECT 1 FROM conversations WHERE id = ?)', params: [...creationAudit.params!, id] }] : []),
  ], { operation: 'Start a team conversation' })
  const thread = await queryFirst<{ id: string }>(db, 'SELECT id FROM conversations WHERE organization_id = ? AND participants_key = ?', [access.organizationId, participantsKey])
  if (!thread) fail(409, 'TEAM_MEMBERS_CHANGED', 'Workspace membership changed while starting the conversation. Choose its members again.', 'member_user_ids')
  if (dedupeKey) {
    const record = await readCreationRecord(db, dedupeKey)
    if (!record || record.entityId !== thread.id) throw new Error(`Team group ${thread.id} has no creation receipt`)
    if (record.requestHash !== requestHash) fail(409, 'IDEMPOTENCY_KEY_REUSED', 'This idempotency key belongs to a different group creation', 'idempotency_key')
  }
  await requireSeat(db, access, thread.id)
  await publishThreadChanged(env, db, thread.id, 'MESSAGE_UPDATE', {})
  return { id: thread.id, created: thread.id === id }
}

export interface TeamGroupOperationInput {
  action: unknown
  idempotency_key: unknown
  name?: unknown
  member_user_ids?: unknown
  user_id?: unknown
}

export interface TeamGroupOperationResult {
  status: 'updated' | 'left'
  conversation_id: string
}

/**
 * Only manual groups have a mutable roster. The operation receipt is committed
 * atomically with its mutation and replays after a leave has ended the seat.
 */
export async function operateTeamGroup(env: TeamEnv, db: DbClient, access: MemberAccessPrincipal, threadId: string, input: TeamGroupOperationInput): Promise<TeamGroupOperationResult> {
  const { action } = input
  if (action !== 'rename' && action !== 'add' && action !== 'remove' && action !== 'leave') fail(422, 'INVALID_GROUP_OPERATION', 'Choose rename, add, remove or leave', 'action')
  for (const field of ['name', 'member_user_ids', 'user_id'] as const) {
    if (input[field] !== undefined && !((action === 'rename' && field === 'name') || (action === 'add' && field === 'member_user_ids') || (action === 'remove' && field === 'user_id'))) {
      fail(422, 'INVALID_GROUP_OPERATION', `${field} is not used by ${action}`, field)
    }
  }
  const key = requestKey(input.idempotency_key)
  const name = action === 'rename' ? groupName(input.name) : undefined
  let memberIds: string[] = []
  if (action === 'add') {
    if (!Array.isArray(input.member_user_ids) || !input.member_user_ids.length || input.member_user_ids.length > MAX_THREAD_MEMBERS
      || input.member_user_ids.some(id => typeof id !== 'string' || !id)) fail(422, 'INVALID_TEAM_MEMBERS', 'Choose current workspace members to add', 'member_user_ids')
    memberIds = [...new Set(input.member_user_ids as string[])].sort()
  }
  const removedUserId = action === 'leave' ? access.userId : action === 'remove' ? input.user_id : null
  if (action === 'remove' && (typeof removedUserId !== 'string' || !removedUserId)) fail(422, 'INVALID_TEAM_MEMBER', 'Choose a participant to remove', 'user_id')
  if (action === 'remove' && removedUserId === access.userId) fail(422, 'USE_LEAVE_GROUP', 'Use Leave group to leave this conversation', 'user_id')
  const dedupeKey = `team-group-operation:${access.organizationId}:${access.userId}:${key}`
  const requestHash = await creationRequestHash({ threadId, action, name, memberIds, removedUserId })
  const currentMember = await queryFirst(db, 'SELECT id FROM member WHERE id = ? AND organizationId = ? AND userId = ?', [access.memberId, access.organizationId, access.userId])
  if (!currentMember) fail(404, 'ORGANIZATION_MEMBER_NOT_FOUND', 'Your workspace membership has ended', 'memberId')
  const publish = async () => {
    try {
      // No payload content is sent to a person whose seat ended. The hub also
      // suppresses this event if the person has since been added again.
      if (typeof removedUserId === 'string') await publishDashboardInvalidation(env, {
        event_id: crypto.randomUUID(), type: 'CONVERSATION_LEAVE', organization_id: access.organizationId,
        conversation_id: threadId, user_id: removedUserId, occurred_at: new Date().toISOString(),
      })
      await publishConversationEvent(env, db, { conversationId: threadId, type: 'MESSAGE_UPDATE' })
    } catch (cause) {
      throw new HTTPError({ statusCode: 503, message: 'The group change was saved, but open apps could not be told. Retry with the same request.',
        data: { code: 'DASHBOARD_PUBLICATION_FAILED', field: 'realtime', committed: true, conversation_id: threadId }, cause })
    }
    return { status: action === 'leave' ? 'left' as const : 'updated' as const, conversation_id: threadId }
  }
  const verifyRecord = (record: NonNullable<Awaited<ReturnType<typeof readCreationRecord>>>) => {
    if (record.entityId !== threadId || record.requestHash !== requestHash) fail(409, 'IDEMPOTENCY_KEY_REUSED', 'This idempotency key belongs to a different group operation', 'idempotency_key')
  }
  const replay = await readCreationRecord(db, dedupeKey)
  if (replay) {
    verifyRecord(replay)
    return await publish()
  }
  const requireGroup = async () => {
    await requireSeat(db, access, threadId)
    const thread = await queryFirst<{ is_group: number; booking_id: string | null; location_id: string | null; created_by_user_id: string | null }>(db,
      "SELECT is_group, booking_id, location_id, created_by_user_id FROM conversations WHERE organization_id = ? AND id = ? AND kind = 'team'", [access.organizationId, threadId])
    if (!thread?.is_group || thread.booking_id || thread.location_id) fail(409, 'TEAM_GROUP_PROTECTED', 'Only manually created internal groups can be changed or left', 'conversation_id')
    if (action !== 'leave' && thread.created_by_user_id !== access.userId && !await canManageGroups(access)) {
      fail(403, 'TEAM_GROUP_MANAGEMENT_REQUIRED', 'Only the group creator and participating workspace owners or admins can manage this group', 'permissions')
    }
  }
  await requireGroup()
  if (action === 'add') {
    const available = await listTeamMembers(env, access)
    if (memberIds.some(id => !available.some(member => member.id === id))) fail(422, 'INVALID_TEAM_MEMBERS', 'Only current members of this workspace can be added', 'member_user_ids')
  }
  if (typeof removedUserId === 'string' && !await queryFirst(db, 'SELECT 1 FROM conversation_participants WHERE organization_id = ? AND conversation_id = ? AND user_id = ?', [access.organizationId, threadId, removedUserId])) {
    fail(404, 'TEAM_GROUP_MEMBER_NOT_FOUND', 'That person is not in this group', 'user_id')
  }
  const permittedManager = await canManageGroups(access)
  const targets = d1JsonStringSet(memberIds)
  const guard = `EXISTS (SELECT 1 FROM conversations t
    JOIN conversation_participants s ON s.conversation_id = t.id
    JOIN member m ON m.organizationId = t.organization_id AND m.userId = s.user_id
    WHERE t.organization_id = ? AND t.id = ? AND t.kind = 'team' AND t.is_group = 1 AND t.booking_id IS NULL AND t.location_id IS NULL AND s.role = 'member'
      AND m.id = ? AND m.userId = ? AND m.role = ?
      AND (? = 'leave' OR t.created_by_user_id = ? OR ? = 1))`
  const guardParams: unknown[] = [access.organizationId, threadId, access.memberId, access.userId, access.role, action, access.userId, Number(permittedManager)]
  const conditions = [guard]
  if (action === 'add') {
    conditions.push(`(SELECT COUNT(*) FROM member WHERE organizationId = ? AND userId IN (SELECT value FROM json_each(?))) = ?`)
    guardParams.push(access.organizationId, targets, memberIds.length)
    conditions.push(`(SELECT COUNT(*) FROM conversation_participants WHERE conversation_id = ? AND role = 'member') +
      (SELECT COUNT(*) FROM member m WHERE m.organizationId = ? AND m.userId IN (SELECT value FROM json_each(?))
        AND NOT EXISTS (SELECT 1 FROM conversation_participants s WHERE s.conversation_id = ? AND s.user_id = m.userId AND s.role = 'member')) <= ?`)
    guardParams.push(threadId, access.organizationId, targets, threadId, MAX_THREAD_MEMBERS)
  }
  if (typeof removedUserId === 'string') {
    conditions.push('EXISTS (SELECT 1 FROM conversation_participants s WHERE s.conversation_id = ? AND s.user_id = ?)')
    guardParams.push(threadId, removedUserId)
  }
  const audit = organizationEventQuery({ organizationId: access.organizationId, actorId: access.userId, eventType: 'team.group_updated', entityType: 'team_thread', entityId: threadId,
    dedupeKey, metadata: { request_hash: requestHash, action, name, member_user_ids: memberIds, removed_user_id: removedUserId },
  })
  // Only this batch's freshly inserted receipt admits its writes. A different
  // request racing with the same key must never borrow the earlier receipt.
  const receipt = 'EXISTS (SELECT 1 FROM activity_entries WHERE id = ?)'
  const receiptId = audit.params![0]
  const writes: BatchQuery[] = [{ query: audit.query + ` WHERE ${conditions.join(' AND ')}`, params: [...audit.params!, ...guardParams] }]
  if (action === 'rename') writes.push({ query: `UPDATE conversations SET name = ? WHERE organization_id = ? AND id = ? AND ${receipt}`, params: [name, access.organizationId, threadId, receiptId] })
  if (action === 'add') writes.push({
    query: `INSERT INTO conversation_participants (conversation_id, organization_id, user_id, role, created_at)
      SELECT ?, m.organizationId, m.userId, 'member', ? FROM member m WHERE m.organizationId = ? AND m.userId IN (SELECT value FROM json_each(?)) AND ${receipt}
      ON CONFLICT (conversation_id, user_id) DO UPDATE SET role = 'member' WHERE conversation_participants.role IS NULL`,
    params: [threadId, new Date().toISOString(), access.organizationId, targets, receiptId],
  })
  if (typeof removedUserId === 'string') writes.push({
    query: `DELETE FROM conversation_participants WHERE organization_id = ? AND conversation_id = ? AND user_id = ? AND ${receipt}`,
    params: [access.organizationId, threadId, removedUserId, receiptId],
  })
  try {
    await executeBatch(db, writes, { operation: 'Update a team group' })
  } catch (error) {
    if (!isUniqueDedupeConflict(error)) throw error
    const concurrent = await readCreationRecord(db, dedupeKey)
    if (!concurrent) throw error
    verifyRecord(concurrent)
  }
  const committed = await readCreationRecord(db, dedupeKey)
  if (!committed) {
    await requireGroup()
    fail(409, 'TEAM_GROUP_CHANGED', 'Group membership changed or the group would exceed 50 members. Reload before trying again.', 'member_user_ids')
  }
  verifyRecord(committed)
  return await publish()
}

/** Team delivery fans out to current participants after the shared message commit. */
export async function notifyTeamParticipants(env: TeamEnv, db: DbClient, row: MessageRow, senderName: string, photoCount: number): Promise<void> {
  const recipients = await queryAll<{ user_id: string }>(db, `SELECT seat.user_id FROM conversation_participants seat
    JOIN member m ON m.organizationId = seat.organization_id AND m.userId = seat.user_id
    WHERE seat.conversation_id = ? AND seat.role = 'member' AND seat.user_id <> ?`, [row.conversation_id, row.author_user_id])
  await notifyTeamMessage(env, db, {
    organizationId: row.organization_id,
    threadId: row.conversation_id,
    messageId: row.id,
    senderName,
    messagePreview: messagePreview(row.body, photoCount),
    recipientUserIds: recipients.map(recipient => recipient.user_id),
  })
}

/**
 * The identity of a direct or contextual conversation: its booking, place and
 * exact seats. The hashed fields keep the shape conversations were first keyed
 * with (a stay's id as `stay_id`, any other booking's as `booking_id`), so an
 * existing conversation is found again.
 */
function threadParticipantsKey(subject: JobSubject | null, locationId: string | null, seatMemberIds: readonly string[]): Promise<string> {
  return creationRequestHash({ stay_id: subject?.unit === 'nights' ? subject.id : null, ...(subject?.unit === 'slot' ? { booking_id: subject.id } : {}),
    location_id: locationId, member_ids: [...new Set(seatMemberIds)].sort() })
}

/** The identity of a job's conversation with exactly these seats: what `createTeamThread` gives the same roster about the same booking or place. */
export function jobThreadParticipantsKey(subject: JobSubject, seatMemberIds: readonly string[]): Promise<string> {
  return subject.unit === 'location' ? threadParticipantsKey(null, subject.id, seatMemberIds) : threadParticipantsKey(subject, null, seatMemberIds)
}

/**
 * Blawby writes into a job's team conversation, a booking's or, for a repair,
 * a place's: a job, a reminder, a move, a cancellation. The conversation with exactly these seats
 * is the one a member starts for the same people (`createTeamThread`), opened
 * here when nobody has yet. The message is sent once per key (kept as its
 * payload's `key`); it alerts only the users named, and like every message
 * from someone else it is unread until read. Owners and admins read it in the
 * conversation.
 */
export async function postAutomaticTeamMessage(env: TeamEnv, db: DbClient, input: {
  organizationId: string; subject: JobSubject; seatMemberIds: readonly string[]; body: string; idempotencyKey: string
  /** A reminder under its own job's card: the conversation says only when, and `body` is what its alert says. */
  reminder?: JobReminder
  /** Who is told, by every channel they keep for team messages; the rest of the roster reads it in the conversation. */
  alertUserIds: readonly string[]
  /** How the alert names the writer: the business. */
  senderName: string
  /** An existing conversation to post into, seats as they are: what a job's former people are told goes where the job was. */
  threadId?: string
  /** Photos already stored that the post carries: a guest's photos of what needs repair. */
  photoAssetIds?: readonly string[]
  /** The job the message posts or takes back, as it is told. */
  job?: JobFacts
  /** The source record must still match when the message is written. */
  guard?: ConversationGuard
  /** Who made the change the post reports: it is read for them as it is written, so it does not mark their conversation unread. */
  readByUserIds?: readonly string[]
  /** Whose job the post is. */
  memberId?: string | null
  /** The seats this post hands over, written with it. */
  seating?: BatchQuery[]
  /** Whose job it was: told of the handover that ends their seat. */
  leavingUserIds?: readonly string[]
}): Promise<{ threadId: string; messageId: string; created: boolean; alertFailure?: { error: unknown } }> {
  const alert = input.body.trim()
  const body = input.reminder ? jobReminderText(input.reminder, 'en') : alert
  if (!alert || alert.length > MAX_BODY) throw new Error(`An automatic team message must be 1 to ${MAX_BODY} characters`)
  if (input.idempotencyKey.length < 1 || input.idempotencyKey.length > 200) throw new Error('An automatic team message key must be 1 to 200 characters')
  const seatIds = [...new Set(input.seatMemberIds)].sort()
  if (!seatIds.length && !input.threadId) throw new Error('An automatic team message needs a roster')
  let threadId = input.threadId
  if (threadId) {
    if (!await queryFirst(db, "SELECT 1 FROM conversations WHERE organization_id = ? AND id = ? AND kind = 'team'", [input.organizationId, threadId])) throw new Error(`Team conversation ${threadId} does not exist in organization ${input.organizationId}`)
  } else {
    const participantsKey = await jobThreadParticipantsKey(input.subject, seatIds)
    const now = new Date().toISOString()
    const id = (await queryFirst<{ id: string }>(db, 'SELECT id FROM conversations WHERE organization_id = ? AND participants_key = ?', [input.organizationId, participantsKey]))?.id ?? crypto.randomUUID()
    const place = input.subject.unit === 'location'
    await executeBatch(db, [{
      // Only while every seat is a current member; a roster that has lost someone is not opened.
      query: `INSERT INTO conversations (id, organization_id, kind, booking_id, location_id, participants_key, last_message_at, created_at)
              SELECT ?, ?, 'team', ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM ${place ? 'business_locations' : 'bookings'} s WHERE s.organization_id = ? AND s.id = ?)
                AND (SELECT COUNT(*) FROM member WHERE organizationId = ? AND id IN (SELECT value FROM json_each(?))) = ?
              ON CONFLICT (organization_id, participants_key) WHERE participants_key IS NOT NULL DO NOTHING`,
      params: [id, input.organizationId, place ? null : input.subject.id, place ? input.subject.id : null, participantsKey, now, now, input.organizationId, input.subject.id, input.organizationId, d1JsonStringSet(seatIds), seatIds.length],
    }, ...seatQueries(input.organizationId, id, seatIds, now)], { operation: 'Open a job conversation' })
    threadId = (await queryFirst<{ id: string }>(db, 'SELECT id FROM conversations WHERE organization_id = ? AND participants_key = ?', [input.organizationId, participantsKey]))?.id
    if (!threadId) throw new Error(`Automatic team message ${input.idempotencyKey} for ${place ? 'location' : 'booking'} ${input.subject.id} has no conversation: a seat is no longer a member or the ${place ? 'location' : 'booking'} is gone`)
  }
  const messageId = crypto.randomUUID()
  const readAlert = async (conversationId: string): Promise<TeamMessageNotificationInput> => {
    const seated = await queryAll<{ user_id: string }>(db, `SELECT seat.user_id FROM conversation_participants seat
      JOIN member m ON m.organizationId = seat.organization_id AND m.userId = seat.user_id WHERE seat.conversation_id = ? AND seat.role = 'member'`, [conversationId])
    const readers = new Set([...seated.map(seat => seat.user_id), ...input.leavingUserIds ?? []])
    const recipients = input.alertUserIds.filter(userId => readers.has(userId))
    return { organizationId: input.organizationId, threadId: conversationId, messageId, senderName: input.senderName, messagePreview: alert, recipientUserIds: recipients, leavingUserIds: input.leavingUserIds, category: 'tasks' }
  }
  // Assignment seats are already in place. Handover posts change seats in their own write.
  const assignment = input.memberId ? await prepareTeamMessageNotification(env, db, await readAlert(threadId), 'assignment') : undefined
  const now = new Date().toISOString()
  const extra = [...messagePhotoPlacements(input.organizationId, messageId, [...input.photoAssetIds ?? []], now),
    ...(input.readByUserIds ?? []).map(userId => readThroughQuery({ conversationId: threadId, organizationId: input.organizationId, userId, messageId, now })),
    ...(assignment?.receipts ?? []).map(receipt => messageDeliveryQuery(messageId, receipt, now)),
    ...input.seating ?? []]
  const row = await appendMessage(db, {
    id: messageId, conversationId: threadId, authorKind: PLATFORM_MESSAGE_AUTHOR_KIND, authorUserId: null, body, occurredAt: now,
    payload: { key: input.idempotencyKey, job: input.job, ...(input.memberId && { member_id: input.memberId }), ...(input.reminder && { reminder: input.reminder }) }, dedupeKey: teamMessageKey(threadId, input.idempotencyKey), guard: input.guard,
  }, assignment ? { organizationId: input.organizationId, env, photos: [], uploaderUserId: null, extra } : extra)
  const created = row.id === messageId
  let alertFailure: { error: unknown } | undefined
  if (created) {
    try {
      if (input.memberId) await assignment?.send()
      else await notifyTeamMessage(env, db, await readAlert(threadId))
    } catch (error) {
      // The assignment is already actionable. Keep its post and receipts even if the alert failed.
      if (input.memberId) {
        alertFailure = { error }
      } else {
        await executeBatch(db, [{
          query: 'DELETE FROM messages WHERE organization_id = ? AND id = ?', params: [input.organizationId, row.id],
        }], { operation: 'Withdraw an automatic team message whose alert failed' })
        throw error
      }
    }
    try {
      await publishThreadChanged(env, db, threadId, 'MESSAGE_CREATE', { message_id: row.id }, { id: row.id, sequence: row.sequence })
    } catch (error) {
      if (!alertFailure) throw error
      alertFailure = { error: new AggregateError([alertFailure.error, error], 'The assignment alert and conversation publication failed', { cause: alertFailure.error }) }
    }
  }
  return { threadId, messageId: row.id, created, alertFailure }
}

/**
 * A job's conversation keeps its history when its cleaner, owners or admins change: the
 * seats become today's roster and the conversation is addressed by that roster
 * from now on. Access follows the assignment: whoever is no longer on the roster leaves.
 */
export async function jobSeating(db: DbClient, input: { organizationId: string; threadId: string; seatMemberIds: readonly string[]; participantsKey: string }): Promise<{ threadId: string; queries: BatchQuery[] }> {
  // Someone may already have opened the conversation this roster is addressed by ("Message host" after a host joined): that one carries the job from here.
  const addressed = await queryFirst<{ id: string }>(db, 'SELECT id FROM conversations WHERE organization_id = ? AND participants_key = ?', [input.organizationId, input.participantsKey])
  if (addressed) return { threadId: addressed.id, queries: [] }
  return { threadId: input.threadId, queries: [
    { query: `DELETE FROM conversation_participants WHERE organization_id = ? AND conversation_id = ? AND role = 'member'
        AND user_id NOT IN (SELECT userId FROM member WHERE organizationId = ? AND id IN (SELECT value FROM json_each(?)))`,
    params: [input.organizationId, input.threadId, input.organizationId, d1JsonStringSet(input.seatMemberIds)] },
    ...seatQueries(input.organizationId, input.threadId, input.seatMemberIds, new Date().toISOString()),
    { query: "UPDATE conversations SET participants_key = ? WHERE organization_id = ? AND id = ? AND kind = 'team'", params: [input.participantsKey, input.organizationId, input.threadId] },
  ] }
}

/**
 * Report a message in one of the caller's conversations (App Store guideline
 * 1.2). Blawby's operators are emailed before the caller hears it worked;
 * the same key finds the same report.
 */
export async function reportTeamMessage(env: ContentReportEnv, db: DbClient, access: MemberAccessPrincipal, threadId: string, messageId: string, input: { reason: unknown; idempotency_key: unknown }): Promise<ContentReport> {
  await requireSeat(db, access, threadId)
  const reason = reportReason(input.reason)
  if (typeof input.idempotency_key !== 'string' || !input.idempotency_key.trim()) fail(400, 'MISSING_IDEMPOTENCY_KEY', 'Idempotency key is required', 'idempotency_key')
  const message = await queryFirst<{ author_kind: string; author_user_id: string | null; body: string | null }>(db,
    'SELECT author_kind, author_user_id, body FROM messages WHERE organization_id = ? AND conversation_id = ? AND id = ?', [access.organizationId, threadId, messageId])
  if (!message) fail(404, 'TEAM_MESSAGE_NOT_FOUND', 'That message is not in this conversation', 'message_id')
  if (message.author_kind === 'member' && message.author_user_id === access.userId) fail(422, 'OWN_MESSAGE', 'You cannot report your own message', 'message_id')
  const authorUserId = isPlatformMessageAuthor(message.author_kind) ? null : message.author_user_id
  const id = contentReportId(access.userId, input.idempotency_key)
  await executeBatch(db, [contentReportInsert({
    id, organizationId: access.organizationId, reporterUserId: access.userId, subject: 'message', conversationId: null,
    messageId, authorUserId, reason, excerpt: message.body || 'Photos only', blocked: false,
  })], { operation: 'Report a team message' })
  await assertSameReport(db, id, { subject: 'message', conversationId: null, messageId, reason, blocked: false })
  return await announceContentReport(env, db, id)
}

/** Staff removal of a reported message: its photo placements, then the message. */
export function teamMessageRemovalQueries(organizationId: string, messageId: string): BatchQuery[] {
  return [
    { query: `DELETE FROM media_placements WHERE organization_id = ? AND owner_type = 'message' AND owner_id = ?`, params: [organizationId, messageId] },
    { query: 'DELETE FROM messages WHERE organization_id = ? AND id = ?', params: [organizationId, messageId] },
  ]
}
