import { planRentReminders, rentReminderPrefix, rentReminderMessage } from '~/server/domain/rent-reminders'
import { HTTPError } from 'nitro'
import { useNitroApp } from 'nitro/app'
import { execute, executeBatch, queryAllPages, queryFirst, type DbClient, type BatchQuery } from '~/server/db'
import { guestContactKey, guestContactTaskQueries, stayDeliveryDeadline } from './tasks'
import { isValidInstant, localDateAt } from '~/utils/timezone'
import { BOOKING_SCHEDULE_SQL, CHECK_IN_MESSAGE_TITLE, guestMessageDueAt, messageText, messagingError, type BookingMessageSchedule, type ScheduleAnchor } from './guest-message-schedule'
import { bookingSchedule, scheduledGuestMessage, SCHEDULED_MESSAGE_VIEW_SQL, type MessageTemplateRow, type ScheduledGuestMessageRow } from './guest-messaging'
import { guestReplyDestination, operationDedupeKey, sendScheduledGuestReply } from './guest-threads/operations'
import { appendChatMessage, assertConversationAccess, findMessageByDedupeKey, readConversation } from './conversations'
import { deliverSessionReply } from './session-conversations'
import { BusinessWakeFailure, publishConversationEvent, type GuestInboxPublicationEnv } from '~/server/cloudflare/guest-inbox-events'
import { ChannexError } from '~/server/integrations/channex/client'
import { BOOKING_RECORDS_SQL, bookedRecordGuard, bookedRecordWindow, getGuestRequest, readBookedRecord, type BookedRecord } from './requests'
import { memberAccessPrincipal, resolveMembership, type MemberAccessPrincipal } from '~/server/utils/member-access'
import type { CloudflareEnv } from '~/server/utils/auth'
import type { StayAccess } from './stays'
import { sendTaskSend } from './cleaner-jobs'
import { DeliveryAlreadyResentError, supersededDeliverySql } from './guest-threads/deliveries'
import { isKnownSendFailure } from './guest-threads/inbox'
import { notifyMessageNotDelivered, raiseSettledFailures } from '~/server/utils/notifications'
import { readGuestMessageBooking, hasGuestMessageVariables, renderGuestMessage } from './guest-message-variables'

type Plan = Pick<ScheduledGuestMessageRow, 'due_at' | 'status' | 'reason' | 'error_code' | 'error_field'>

/** The one way a message fails, with the reason it was given. */
const didNotSend = (reason: string, code = 'DELIVERY_FAILED') => ({ status: 'failed' as const, reason, error_code: code, error_field: 'delivery' })
/** The kind of failure an error names, recorded with it. */
const failureCode = (error: unknown) => error instanceof HTTPError ? (error.data as { code?: string } | undefined)?.code : undefined

/** The day and instant a schedule counts from at the record's start and end. */
function anchors(record: BookedRecord): { check_in: ScheduleAnchor; check_out: ScheduleAnchor } {
  const window = bookedRecordWindow(record)
  return { check_in: window.start, check_out: window.end }
}

/** A scheduled message belongs to its conversation: a send-later reply's own, or its booking's; every booking has one. */
export async function publishScheduledGuestMessageChange(
  db: DbClient,
  env: GuestInboxPublicationEnv,
  row: Pick<ScheduledGuestMessageRow, 'conversation_id' | 'author_user_id'>,
  type: 'MESSAGE_CREATE' | 'MESSAGE_UPDATE' = 'MESSAGE_UPDATE',
): Promise<void> {
  if (row.conversation_id === null) messagingError(500, 'INVALID_MESSAGE_BOOKING', 'The scheduled message has no conversation; open apps could not be updated', 'conversationId')
  await publishConversationEvent(env, db, { conversationId: row.conversation_id, type, scheduledAuthorId: row.author_user_id, ...(type === 'MESSAGE_UPDATE' && { scheduled: true }) })
}

function validTimestamp(value: string, field: string): void {
  if (!isValidInstant(value) || new Date(value).toISOString() !== value) messagingError(500, 'INVALID_MESSAGING_DATA', `The stored ${field} timestamp is invalid`, field)
}

function bookingReceivedAt(source: BookedRecord): string | null {
  const receivedAt = source.confirmed_at
  if (receivedAt === null && source.respond_by !== null) messagingError(500, 'INVALID_MESSAGE_SOURCE', 'The confirmed stay has no confirmation event.', 'source')
  if (receivedAt !== null) validTimestamp(receivedAt, 'receivedAt')
  return receivedAt
}

/** A message a guest would be sent, and when: what is waiting for their email. */
interface Waiting { title: string; due_at: string }
/**
 * `none`: a direct stay whose guest has no email. Nothing is stored for them, and the planners answer what is waiting.
 * `gained`: they can now be reached, so a message that fell due since the booking was made is still theirs.
 */
type Reach = 'has' | 'gained' | 'none'

async function guestReach(db: DbClient, source: BookedRecord): Promise<Reach> {
  if (source.unit !== 'nights' || source.channel !== 'direct' || source.status === 'cancelled' || source.conversation_id === null) return 'has'
  const guest = await getGuestRequest(db, source.conversation_id, source.organization_id)
  if (!guest) messagingError(500, 'INVALID_MESSAGE_SOURCE', 'The booking’s conversation is missing; its messages could not be planned', 'source')
  if ((await guestReplyDestination(db, guest)).channel === null) return 'none'
  // A dismissed task stays dismissed, so it says so only until the first message is planned after it.
  return await queryFirst(db, `SELECT 1 FROM tasks t WHERE t.organization_id = ? AND t.dedupe_key = ? AND (t.status = 'open' OR t.status = 'skipped' AND NOT EXISTS (
    SELECT 1 FROM scheduled_guest_messages m WHERE m.organization_id = t.organization_id AND m.booking_id = t.subject_id AND m.created_at >= t.closed_at))`,
  [source.organization_id, guestContactKey(source.id)]) ? 'gained' : 'has'
}

/** Only pending plans change. A completed or attempted send can never be recreated. */
async function plan(db: DbClient, template: MessageTemplateRow, source: BookedRecord, now: string, reach: Reach): Promise<Waiting | null> {
  // A review-mode lodging request becomes a reservation when its payment confirms it.
  if (source.status === 'pending' && source.respond_by !== null) return null
  // A class or experience date's start and end are one message to everyone booked into it, in its conversation.
  // A date this offering's bookings have all left (cancelled or moved) is sent nothing.
  await cancelEmptySessionPlans(db, source.organization_id, { templateId: template.id, productId: source.product_id }, now)
  const schedule = bookingSchedule(template)
  // Channel-scoped or personalized messages belong in each guest's own conversation.
  const shared = schedule !== null && schedule.trigger !== 'booking_received'
    && schedule.channels === undefined && !hasGuestMessageVariables(template.body) ? schedule : null
  const sessionPlan = source.session_conversation_id === null ? 'individual'
    : await planSessionMessage(db, template, source, source.session_conversation_id, now, shared)
  if (sessionPlan === 'handled') return null
  const existing = await queryFirst<ScheduledGuestMessageRow>(db, 'SELECT * FROM scheduled_guest_messages WHERE template_id = ? AND booking_id = ?', [template.id, source.id])
  if (existing && existing.status !== 'pending') return null
  const save = async (values: Plan): Promise<Waiting | null> => {
    if (reach === 'none') return values.status === 'pending' && values.due_at !== null ? { title: template.title, due_at: values.due_at } : null
    await savePlan(db, template, source, existing, values, now)
    return null
  }
  const covered = schedule !== null && schedule.product_ids.includes(source.offering_id)
  const channelMatches = covered && (schedule.channels === undefined || schedule.channels.includes(source.channel))
  const guard = bookedRecordGuard(source)
  if (!channelMatches || source.status === 'cancelled') {
    if (existing) await execute(db, `UPDATE scheduled_guest_messages SET status = 'cancelled', error_code = ?, reason = NULL, updated_at = ?
      WHERE id = ? AND status = 'pending' AND updated_at = ?
        AND EXISTS (SELECT 1 FROM message_templates WHERE id = ? AND organization_id = ? AND version = ?) AND ${guard.query}`,
    [source.status === 'cancelled' ? (source.unit === 'nights' ? 'stay_cancelled' : 'booking_cancelled') : covered ? 'channel_removed' : 'offering_removed', now, existing.id, existing.updated_at,
      template.id, template.organization_id, template.version, ...guard.params])
    return null
  }
  let values: Plan
  try {
    let due: string
    if (schedule.trigger === 'booking_received') {
      const receivedAt = bookingReceivedAt(source)
      if (receivedAt === null) {
        return await save({ due_at: null, status: 'skipped', reason: 'This stay was imported or was already known before new-reservation scheduling. No new-reservation message will be sent.', error_code: null, error_field: null })
      }
      if (template.schedule_enabled_at === null) messagingError(500, 'INVALID_MESSAGE_TEMPLATE', 'The schedule has no activation timestamp', 'scheduleEnabledAt')
      if (receivedAt <= template.schedule_enabled_at) {
        return await save({ due_at: null, status: 'skipped', reason: `The ${bookingNoun(source)} was received before this schedule was activated. No new-${bookingNoun(source)} message will be sent.`, error_code: null, error_field: null })
      }
      due = new Date(Date.parse(receivedAt) + schedule.delay_minutes * 60000).toISOString()
    } else {
      due = guestMessageDueAt(schedule, anchors(source), source.timezone)
      if (sessionPlan === 'late' && due < source.created_at) due = source.created_at
    }
    validTimestamp(template.updated_at, 'template.updated_at')
    validTimestamp(source.updated_at, 'source.updatedAt')
    // A guest who could not be reached is owed what the booking's creation would have planned, for as long as they are staying.
    const owed = reach !== 'has' && stayDeliveryDeadline(source) > now
    if (owed && template.schedule_enabled_at === null) messagingError(500, 'INVALID_MESSAGE_TEMPLATE', 'The schedule has no activation timestamp', 'scheduleEnabledAt')
    const changedAt = (owed ? [template.schedule_enabled_at!, source.created_at] : [template.updated_at, source.updated_at]).sort().at(-1)!
    // A zero-delay rule can become due at the same instant the booking arrives.
    const sendsOnReceipt = schedule.trigger === 'booking_received' ? schedule.delay_minutes === 0 : sessionPlan === 'late' && due === source.created_at
    let past = (due < changedAt || (due === changedAt && !sendsOnReceipt)) && (!existing || existing.due_at !== due)
    const checkout = source.unit === 'nights' && schedule.trigger !== 'check_out' ? bookedRecordWindow(source).end : null
    const afterCheckout = (at: string) => checkout !== null && (source.actual_check_out_date !== null || checkout.instant === null
      ? localDateAt(new Date(at), source.timezone) >= (source.actual_check_out_date ?? checkout.date)
      : Date.parse(at) >= Date.parse(checkout.instant))
    let lateAfterCheckout = owed && !past && due <= now && afterCheckout(now)
    if (past && checkout !== null && source.status === 'confirmed' && schedule.trigger === 'check_in' && schedule.send_if_booked_late) {
      if (template.schedule_enabled_at === null) messagingError(500, 'INVALID_MESSAGE_TEMPLATE', 'The schedule has no activation timestamp', 'scheduleEnabledAt')
      const receivedAt = bookingReceivedAt(source)
      // Only a new receipt can catch up. An import, edit or replay does not create a new booking event.
      if (receivedAt !== null && receivedAt > template.schedule_enabled_at && receivedAt > due && !afterCheckout(receivedAt)) {
        due = receivedAt
        past = false
        lateAfterCheckout = afterCheckout(now)
      }
    }
    const reason = lateAfterCheckout ? 'Checkout passed before this late-booking message could be sent.'
      : afterCheckout(due) ? 'This message would be due at or after checkout.'
        : past ? `This event was already in the past when the schedule or ${bookingNoun(source)} changed.` : null
    values = { due_at: due, status: reason ? 'skipped' : 'pending', reason, error_code: null, error_field: null }
  } catch (error) {
    if (!(error instanceof HTTPError)) throw error
    reportUnlistedFailure(failureCode(error), error)
    values = { due_at: null, ...didNotSend(error.message, failureCode(error)) }
  }
  // An unchanged plan is not rewritten.
  if (existing && existing.template_version === template.version && existing.template_title === template.title && existing.body === template.body && existing.product_id === source.product_id && existing.timezone === source.timezone
    && (Object.keys(values) as (keyof Plan)[]).every(key => existing[key] === values[key])) return null
  return await save(values)
}

/** A kind nobody has a sentence for is a defect to report, not only to record. */
function reportUnlistedFailure(code: string | undefined, cause: unknown) {
  if (code !== undefined && !isKnownSendFailure(code)) useNitroApp().captureError?.(new Error(`A send failed for a reason with no sentence: ${code}`, { cause }), { tags: ['scheduled-message'] })
}

const EMPTY_SESSION_REASON = 'empty_session'

/** Pending date messages whose date has no confirmed booking left are cancelled. */
async function cancelEmptySessionPlans(db: DbClient, organizationId: string, scope: { templateId: string; productId: string } | { id: string }, now: string): Promise<void> {
  await execute(db, `UPDATE scheduled_guest_messages SET status = 'cancelled', error_code = ?, reason = NULL, updated_at = ?
    WHERE organization_id = ? AND ${'id' in scope ? 'id = ?' : 'template_id = ? AND product_id = ?'} AND booking_id IS NULL AND template_id IS NOT NULL AND status = 'pending'
      AND NOT EXISTS (SELECT 1 FROM conversations c JOIN bookings b ON b.organization_id = c.organization_id AND b.product_session_id = c.product_session_id
        WHERE c.id = scheduled_guest_messages.conversation_id AND c.organization_id = scheduled_guest_messages.organization_id AND b.status = 'confirmed')`,
  [EMPTY_SESSION_REASON, now, organizationId, ...('id' in scope ? [scope.id] : [scope.templateId, scope.productId])])
}

/**
 * A template's start or end message for a class or experience date: one row
 * for its conversation (no booking), due as the date's start or end reads it,
 * while the template covers the offering and someone is booked into the date.
 * A date can share a template until its first individual send. After that,
 * the remaining bookings use their own conversations. Once sent to the date,
 * the template is already in the guest's shared conversation.
 */
async function planSessionMessage(db: DbClient, template: MessageTemplateRow, source: BookedRecord, conversationId: string, now: string, schedule: Exclude<BookingMessageSchedule, { trigger: 'booking_received' }> | null): Promise<'handled' | 'individual' | 'late'> {
  const [existing, booked] = await Promise.all([
    queryFirst<ScheduledGuestMessageRow>(db, 'SELECT * FROM scheduled_guest_messages WHERE template_id = ? AND conversation_id = ? AND booking_id IS NULL', [template.id, conversationId]),
    queryFirst<{ individual: number }>(db, `SELECT MAX(CASE WHEN m.id IS NULL THEN 0 ELSE 1 END) AS individual
      FROM conversations c JOIN bookings b ON b.organization_id = c.organization_id AND b.product_session_id = c.product_session_id
      LEFT JOIN scheduled_guest_messages m ON m.booking_id = b.id AND m.template_id = ? AND m.status IN ('sending', 'sent', 'failed')
      WHERE c.id = ? AND c.organization_id = ? AND b.status = 'confirmed'
      GROUP BY c.id`, [template.id, conversationId, source.organization_id]),
  ])
  const templateGuard = { query: 'EXISTS (SELECT 1 FROM message_templates WHERE id = ? AND organization_id = ? AND version = ?)', params: [template.id, template.organization_id, template.version] }
  const attempted = existing && ['sending', 'sent', 'failed'].includes(existing.status)
  // A failure's recipient set was fixed when the attempt finished. Bookings made after it still need their own send.
  if (existing && existing.status === 'failed'
    && source.created_at > existing.updated_at && (!existing.started_at || source.created_at > existing.started_at)) return 'late'
  const shared = schedule && schedule.product_ids.includes(source.offering_id) && booked && !booked.individual
  if (attempted || shared) await execute(db, `UPDATE scheduled_guest_messages SET status = 'cancelled', error_code = ?, reason = NULL, updated_at = ?
    WHERE template_id = ? AND booking_id = ? AND status = 'pending' AND ${templateGuard.query}`,
  ['shared_conversation', now, template.id, source.id, ...templateGuard.params])
  if (attempted) return 'handled'
  if (!shared) {
    if (existing?.status === 'pending') await execute(db, `UPDATE scheduled_guest_messages SET status = 'cancelled', error_code = ?, reason = NULL, updated_at = ? WHERE id = ? AND status = 'pending' AND updated_at = ? AND ${templateGuard.query}`,
      [!booked ? EMPTY_SESSION_REASON : !schedule || booked.individual ? 'individual_conversations' : 'offering_removed', now, existing.id, existing.updated_at, ...templateGuard.params])
    return 'individual'
  }
  if (existing && existing.status !== 'pending') return 'handled'
  let values: Plan
  try {
    const due = guestMessageDueAt(schedule, anchors(source), source.timezone)
    values = !existing && due <= now
      ? { due_at: due, status: 'skipped', reason: 'This date’s start or end had already passed when the message was planned.', error_code: null, error_field: null }
      : { due_at: due, status: 'pending', reason: null, error_code: null, error_field: null }
  } catch (error) {
    if (!(error instanceof HTTPError)) throw error
    reportUnlistedFailure(failureCode(error), error)
    values = { due_at: null, ...didNotSend(error.message, failureCode(error)) }
  }
  if (existing && existing.template_version === template.version && existing.template_title === template.title && existing.body === template.body && existing.product_id === source.product_id && existing.timezone === source.timezone
    && (Object.keys(values) as (keyof Plan)[]).every(key => existing[key] === values[key])) return 'handled'
  const id = existing?.id ?? crypto.randomUUID()
  await executeBatch(db, [{ ...planFailureAlert(values, source.organization_id, id), ...existing ? {
    query: `UPDATE scheduled_guest_messages SET product_id = ?, template_title = ?, template_version = ?, body = ?, due_at = ?, timezone = ?, status = ?, reason = ?, error_code = ?, error_field = ?, updated_at = ?
      WHERE id = ? AND status = 'pending' AND updated_at = ? AND ${templateGuard.query}`,
    params: [source.product_id, template.title, template.version, template.body, values.due_at, source.timezone, values.status, values.reason, values.error_code, values.error_field, now, existing.id, existing.updated_at, ...templateGuard.params],
  } : {
    query: `INSERT INTO scheduled_guest_messages (id, organization_id, product_id, conversation_id, template_id, template_title, template_version,
      body, due_at, timezone, status, reason, error_code, error_field, created_at, updated_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${templateGuard.query}
      ON CONFLICT DO NOTHING`,
    params: [id, source.organization_id, source.product_id, conversationId, template.id, template.title, template.version,
      template.body, values.due_at, source.timezone, values.status, values.reason, values.error_code, values.error_field, now, now, ...templateGuard.params],
  } }], { operation: 'Plan a session’s scheduled message' })
  return 'handled'
}

/** A message that could not be planned is one nobody will send: the plan that records it alerts, as a failed send does. */
const planFailureAlert = (values: Plan, organizationId: string, scheduledMessageId: string): Pick<BatchQuery, 'event'> =>
  values.status === 'failed' ? { event: { type: 'message.not_delivered', organization_id: organizationId, scheduled_message_id: scheduledMessageId } } : {}

async function savePlan(db: DbClient, template: MessageTemplateRow, source: BookedRecord, existing: ScheduledGuestMessageRow | null, values: Plan, now: string): Promise<void> {
  // Both observed sources are part of the write. A stale planner can neither
  // overwrite a newer snapshot nor insert one after a concurrent edit.
  const guard = bookedRecordGuard(source)
  const scope = `EXISTS (SELECT 1 FROM message_templates WHERE id = ? AND organization_id = ? AND version = ?) AND ${guard.query}`
  const guards = [template.id, template.organization_id, template.version, ...guard.params]
  const id = existing?.id ?? crypto.randomUUID()
  await executeBatch(db, [{ ...source.conversation_id === null ? {} : planFailureAlert(values, source.organization_id, id), ...existing ? {
    query: `UPDATE scheduled_guest_messages SET product_id = ?, template_title = ?, template_version = ?, body = ?, due_at = ?, timezone = ?, status = ?, reason = ?, error_code = ?, error_field = ?, updated_at = ?
      WHERE id = ? AND status = 'pending' AND updated_at = ? AND ${scope}`,
    params: [source.product_id, template.title, template.version, template.body, values.due_at, source.timezone, values.status, values.reason, values.error_code, values.error_field, now, existing.id, existing.updated_at, ...guards],
  } : {
    query: `INSERT INTO scheduled_guest_messages (id, organization_id, product_id, booking_id, template_id, template_title, template_version,
      body, due_at, timezone, status, reason, error_code, error_field, created_at, updated_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${scope}
      ON CONFLICT(template_id, booking_id) DO NOTHING`,
    params: [id, source.organization_id, source.product_id, source.id, template.id, template.title, template.version,
      template.body, values.due_at, source.timezone, values.status, values.reason, values.error_code, values.error_field, now, now, ...guards],
  } }], { operation: 'Plan scheduled guest message' })
}

// The reasons the planner itself cancels a check-in message. Only these come
// back when the stay or instructions become eligible again; a manager's
// cancellation stays cancelled.
const CHECK_IN_NOT_CONFIRMED = 'stay_unconfirmed'
const CHECK_IN_NO_INSTRUCTIONS = 'missing_check_in_instructions'
const CHECK_IN_NO_CONVERSATION = 'missing_guest_conversation'

/** What a booking is called in a planner's reasons. */
function bookingNoun(record: Pick<BookedRecord, 'unit'>): string {
  return record.unit === 'nights' ? 'stay' : 'booking'
}

/** A nights booking and its home's check-in instructions. */
type CheckInStay = BookedRecord & { check_in_instructions: string | null }
const CHECK_IN_STAYS_SQL = `SELECT br.*, c.check_in_instructions FROM ${BOOKING_RECORDS_SQL} br
  JOIN product_stay_configs c ON c.organization_id = br.organization_id AND c.product_id = br.product_id WHERE br.unit = 'nights'`

/**
 * Every confirmed stay is sent its home's check-in instructions at 10:00 the day
 * before arrival in the home's timezone, or at once when it was booked after
 * that. Airbnb guests never see Blawby's instructions otherwise. The body is
 * refreshed from the home until it is sent; a home without instructions, or a
 * stay with no guest conversation, sends nothing.
 */
async function planCheckInMessage(db: DbClient, stay: CheckInStay, now: string, reach: Reach): Promise<Waiting | null> {
  const existing = await queryFirst<ScheduledGuestMessageRow>(db, 'SELECT * FROM scheduled_guest_messages WHERE booking_id = ? AND template_id IS NULL AND template_title = ?',
    [stay.id, CHECK_IN_MESSAGE_TITLE])
  const plannerCancelled = existing?.status === 'cancelled' && [CHECK_IN_NOT_CONFIRMED, CHECK_IN_NO_INSTRUCTIONS, CHECK_IN_NO_CONVERSATION].includes(existing.error_code ?? '')
  if (existing && existing.status !== 'pending' && !plannerCancelled) return null
  const instructions = stay.check_in_instructions?.trim() ? stay.check_in_instructions : null
  const guard = bookedRecordGuard(stay)
  const scope = `${guard.query} AND EXISTS (SELECT 1 FROM product_stay_configs c WHERE c.organization_id = ? AND c.product_id = ? AND c.check_in_instructions IS ?)`
  const guards = [...guard.params, stay.organization_id, stay.product_id, stay.check_in_instructions]
  const arrival = bookedRecordWindow(stay).start
  const arrived = arrival.instant === null ? arrival.date < new Intl.DateTimeFormat('en-CA', { timeZone: stay.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now)) : arrival.instant <= now
  if (stay.status !== 'confirmed' || instructions === null || stay.conversation_id === null || arrived) {
    if (existing?.status === 'pending') {
      const code = stay.status !== 'confirmed' ? CHECK_IN_NOT_CONFIRMED : instructions === null ? CHECK_IN_NO_INSTRUCTIONS
        : stay.conversation_id === null ? CHECK_IN_NO_CONVERSATION : null
      await execute(db, `UPDATE scheduled_guest_messages SET status = ?, reason = ?, error_code = ?, updated_at = ? WHERE id = ? AND status = 'pending' AND updated_at = ?`,
        [code === null ? 'skipped' : 'cancelled', code === null ? 'Check-in had already passed.' : null, code, now, existing.id, existing.updated_at])
    }
    return null
  }
  const planned = guestMessageDueAt({ trigger: 'check_in', offset_days: -1, local_time: '10:00', product_ids: [] }, anchors(stay), stay.timezone)
  const due = planned > now ? planned : existing?.status === 'pending' && existing.due_at && existing.due_at <= now ? existing.due_at : now
  if (reach === 'none') return { title: CHECK_IN_MESSAGE_TITLE, due_at: due }
  if (existing?.status === 'pending' && existing.body === instructions && existing.due_at === due
    && existing.timezone === stay.timezone) return null
  if (existing) {
    await execute(db, `UPDATE scheduled_guest_messages SET body = ?, due_at = ?, timezone = ?, status = 'pending', reason = NULL, error_code = NULL, updated_at = ?
      WHERE id = ? AND status = ? AND updated_at = ? AND ${scope}`,
    [instructions, due, stay.timezone, now, existing.id, existing.status, existing.updated_at, ...guards])
  } else {
    await execute(db, `INSERT INTO scheduled_guest_messages (id, organization_id, product_id, booking_id, template_id, template_title, template_version,
      body, due_at, timezone, status, created_at, updated_at)
      SELECT ?, ?, ?, ?, NULL, ?, 1, ?, ?, ?, 'pending', ?, ? WHERE ${scope}
      ON CONFLICT(booking_id) WHERE template_id IS NULL AND template_title = 'Check-in instructions' DO NOTHING`,
    [crypto.randomUUID(), stay.organization_id, stay.product_id, stay.id, CHECK_IN_MESSAGE_TITLE,
      instructions, due, stay.timezone, now, now, ...guards])
  }
  return null
}

/**
 * Plan every automatic message for one booking, after anything about it
 * changed: created, confirmed, cancelled, moved, or linked to its conversation.
 * A stay is also planned its home's check-in instructions. A direct stay
 * whose guest has no email has no message stored: it is a task for its host
 * while something is waiting for them, and this runs again when one is saved.
 */
export async function planSourceMessages(db: DbClient, organizationId: string, bookingId: string, now = new Date().toISOString()): Promise<void> {
  const row = await readBookedRecord(db, organizationId, bookingId)
  if (!row) messagingError(500, 'INVALID_MESSAGE_SOURCE', 'The booking or its offering is missing; its messages could not be planned', 'source')
  const reach = await guestReach(db, row)
  if (reach === 'none') await execute(db, "DELETE FROM scheduled_guest_messages WHERE organization_id = ? AND booking_id = ? AND status = 'pending' AND author_user_id IS NULL AND task_id IS NULL", [organizationId, row.id])
  const waiting: Array<Waiting | null> = []
  if (row.unit === 'nights') {
    const stay = await queryFirst<CheckInStay>(db, `${CHECK_IN_STAYS_SQL} AND br.organization_id = ? AND br.id = ?`, [organizationId, row.id])
    if (!stay) messagingError(500, 'INVALID_MESSAGE_SOURCE', 'The stay’s home is missing; its messages could not be planned', 'source')
    waiting.push(await planCheckInMessage(db, stay, now, reach))
    await planRentReminders(db, organizationId, bookingId, now)
  }
  const templates = await queryAllPages<MessageTemplateRow>(db, `SELECT * FROM message_templates WHERE organization_id = ? AND ${BOOKING_SCHEDULE_SQL} ORDER BY id`, [organizationId])
  for (const template of templates) waiting.push(await plan(db, template, row, now, reach))
  if (row.unit === 'nights' && row.channel === 'direct' && row.status !== 'pending') {
    const first = waiting.filter(message => message !== null).sort((left, right) => left.due_at.localeCompare(right.due_at))[0]
    await executeBatch(db, guestContactTaskQueries(row, { message: first?.title ?? null, reachable: row.status !== 'cancelled' && reach !== 'none', now }), { operation: 'Ask for the email of a guest nothing can reach' })
  }
}

/** The stays waiting for their guest's email, planned again: a changed or deleted automatic message may be the one they were waiting for. */
export async function planUnreachableStays(db: DbClient, organizationId: string, now = new Date().toISOString()): Promise<void> {
  const stays = await queryAllPages<{ id: string }>(db, "SELECT subject_id AS id FROM tasks WHERE organization_id = ? AND kind = 'message_delivery' AND subject_type = 'booking' AND status = 'open' ORDER BY id", [organizationId])
  for (const stay of stays) await planSourceMessages(db, organizationId, stay.id, now)
}

/** One message planned for a booking whose guest can be reached; anyone else's booking is planned whole. */
async function planOne(db: DbClient, row: BookedRecord, now: string, message: (reach: Reach) => Promise<unknown>): Promise<void> {
  const reach = await guestReach(db, row)
  if (reach === 'has') await message(reach)
  else await planSourceMessages(db, row.organization_id, row.id, now)
}

/** Every record the template names that can still be due, and every one it has pending. */
export async function planTemplateMessages(db: DbClient, template: MessageTemplateRow, now = new Date().toISOString()): Promise<void> {
  const schedule = bookingSchedule(template)
  if (!schedule) messagingError(500, 'INVALID_MESSAGE_TEMPLATE', 'The automatic message has no schedule', 'schedule')
  const offset = schedule.trigger === 'booking_received' ? 0 : 'offset_days' in schedule ? schedule.offset_days : Math.ceil(schedule.offset_hours / 24)
  const rows = await queryAllPages<BookedRecord>(db, `SELECT br.* FROM ${BOOKING_RECORDS_SQL} br WHERE br.organization_id = ?
    AND ((br.offering_id IN (SELECT value FROM json_each(?)) AND br.ends_at >= strftime('%Y-%m-%d', ?, CASE WHEN br.unit = 'nights' THEN '-1 day' ELSE ? END))
      OR EXISTS (SELECT 1 FROM scheduled_guest_messages m WHERE m.template_id = ? AND m.status = 'pending' AND m.booking_id = br.id)
      OR EXISTS (SELECT 1 FROM scheduled_guest_messages m WHERE m.template_id = ? AND m.status = 'pending' AND m.booking_id IS NULL AND m.conversation_id = br.session_conversation_id))
    ORDER BY br.id`,
  [template.organization_id, JSON.stringify(schedule.product_ids), now, `-${Math.max(0, offset) + 1} days`, template.id, template.id])
  for (const row of rows) await planOne(db, row, now, reach => plan(db, template, row, now, reach))
}

export async function planHomeMessages(db: DbClient, organizationId: string, locationId: string, now = new Date().toISOString()): Promise<void> {
  const rows = await queryAllPages<{ id: string }>(db, `SELECT br.id FROM ${BOOKING_RECORDS_SQL} br
    WHERE br.organization_id = ? AND br.unit = 'nights' AND br.location_id = ? AND br.status <> 'cancelled' ORDER BY br.id`, [organizationId, locationId])
  for (const row of rows) await planSourceMessages(db, organizationId, row.id, now)
}

/** A guide edit updates the home’s check-in message for upcoming visits. */
export async function planStayCheckInMessages(db: DbClient, organizationId: string, productId: string, now = new Date().toISOString()): Promise<void> {
  const stays = await queryAllPages<CheckInStay>(db, `${CHECK_IN_STAYS_SQL} AND br.organization_id = ? AND br.product_id = ?
    AND br.status = 'confirmed' AND br.ends_at >= date(?, '-1 day') ORDER BY br.id`, [organizationId, productId, now])
  for (const stay of stays) await planOne(db, stay, now, reach => planCheckInMessage(db, stay, now, reach))
}

/** A send time is a future instant, at most a year ahead. */
function validateDueAt(value: unknown, now: string): string {
  if (typeof value !== 'string' || !isValidInstant(value)) messagingError(422, 'INVALID_MESSAGING_FIELD', 'due_at must be an ISO 8601 instant', 'due_at')
  const instant = new Date(value).toISOString()
  if (instant <= now) messagingError(422, 'SEND_LATER_IN_PAST', 'Choose a time in the future', 'due_at')
  if (Date.parse(instant) - Date.parse(now) > 366 * 86_400_000) messagingError(422, 'SEND_LATER_TOO_FAR', 'Choose a time within the next year', 'due_at')
  return instant
}

/**
 * A member's own reply, put in the outbox to go out at due_at as their reply.
 * Nothing is scheduled to a guest the reply could not reach.
 */
export async function scheduleGuestReply(db: DbClient, principal: MemberAccessPrincipal, conversation_id: string, value: { body: unknown; due_at: unknown }, now = new Date().toISOString()) {
  const body = messageText(value.body, 'body', 5000)
  const due = validateDueAt(value.due_at, now)
  const thread = await getGuestRequest(db, conversation_id, principal.organizationId)
  if (!thread) messagingError(404, 'THREAD_NOT_FOUND', 'Thread not found', 'conversation_id')
  await assertConversationAccess(db, principal, thread.id)
  const destination = await guestReplyDestination(db, thread)
  if (destination.channel === null) messagingError(409, 'GUEST_UNREACHABLE', destination.reason, 'conversation_id')
  const id = crypto.randomUUID()
  await execute(db, `INSERT INTO scheduled_guest_messages (id, organization_id, conversation_id, author_user_id, body, due_at, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`, [id, principal.organizationId, thread.id, principal.userId, body, due, now, now])
  const saved = await queryFirst<ScheduledGuestMessageRow>(db, `${SCHEDULED_MESSAGE_VIEW_SQL} WHERE m.organization_id = ? AND m.id = ?`, [principal.organizationId, id])
  if (!saved) messagingError(500, 'SCHEDULED_MESSAGE_NOT_SAVED', 'The scheduled reply could not be read back', 'scheduled_message_id')
  try {
    await publishScheduledGuestMessageChange(db, principal.env, saved)
  } catch (cause) {
    throw new HTTPError({ statusCode: 503, message: 'Your reply was scheduled, but open apps could not be updated. Reload before scheduling it again.',
      data: { code: 'DASHBOARD_PUBLICATION_FAILED', field: 'realtime', committed: true, scheduled_message_id: saved.id }, cause })
  }
  return scheduledGuestMessage(saved)
}

type SendEnv = CloudflareEnv & Parameters<typeof sendScheduledGuestReply>[1]['env'] & GuestInboxPublicationEnv
async function finishSend(db: DbClient, env: SendEnv, row: ScheduledGuestMessageRow, values: { status: 'sent' | 'failed' | 'skipped'; reason: string | null; error_code: string | null; error_field: string | null; message_id: string | null; sent_at: string | null }, shouldNotify = false): Promise<void> {
  const result = await execute(db, `UPDATE scheduled_guest_messages SET status = ?, reason = ?, error_code = ?, error_field = ?, message_id = ?, sent_at = ?, dismissed_at = NULL, updated_at = ?
      WHERE id = ? AND status = 'sending'`,
  [values.status, values.reason, values.error_code, values.error_field, values.message_id, values.sent_at, new Date().toISOString(), row.id])
  if (result.meta.changes !== 1) messagingError(409, 'SCHEDULED_MESSAGE_NOT_SENDING', 'The scheduled message outcome could not be recorded because it is no longer sending', 'status')
  const publication = row.conversation_id === null ? Promise.resolve()
    : publishScheduledGuestMessageChange(db, env, { ...row, conversation_id: row.conversation_id }, values.message_id === null ? 'MESSAGE_UPDATE' : 'MESSAGE_CREATE')
  if (!shouldNotify || values.status !== 'failed') return publication
  const outcomes = await Promise.allSettled([publication, notifyMessageNotDelivered(env, db, row.organization_id, { scheduledMessageId: row.id })])
  raiseSettledFailures('Scheduled message failure', row.id, outcomes, ['publish conversation change', 'notify responsible members'])
}

/** The idempotency key a row is sent under: a reply's is its author's own, which Inbox Retry reuses. */
function sendKey(row: Pick<ScheduledGuestMessageRow, 'id' | 'author_user_id'>): string {
  return row.author_user_id === null ? `scheduled-guest-message:${row.id}` : `send-later:${row.id}`
}

/**
 * Send one due message. An automatic message's plan is refreshed first so a
 * booking or template change since planning wins; a send-later reply is sent
 * as its author's own reply only while they can still reach the conversation.
 * A claimed row records its outcome. A send that threw did not finish: it
 * fails with its cause and its entry, and is never resent automatically:
 * its host can Resend it.
 */
async function sendScheduledGuestMessage(db: DbClient, env: SendEnv, row: Pick<ScheduledGuestMessageRow, 'id' | 'organization_id' | 'booking_id' | 'author_user_id'>, now: string): Promise<'sent' | 'failed' | 'not_due'> {
  if (row.author_user_id === null) {
    // A date's message is re-planned from a confirmed booking in it: they share its start, end and template.
    // A date nobody is booked into any more is sent nothing.
    const booking = row.booking_id ?? (await queryFirst<{ id: string }>(db, `SELECT b.id FROM scheduled_guest_messages m
      JOIN conversations c ON c.id = m.conversation_id AND c.organization_id = m.organization_id AND c.kind = 'session'
      JOIN bookings b ON b.organization_id = c.organization_id AND b.product_session_id = c.product_session_id AND b.status = 'confirmed'
      WHERE m.id = ? ORDER BY b.created_at, b.id LIMIT 1`, [row.id]))?.id
    if (booking) await planSourceMessages(db, row.organization_id, booking, now)
    else await cancelEmptySessionPlans(db, row.organization_id, { id: row.id }, now)
  }
  const current = await queryFirst<ScheduledGuestMessageRow>(db, `${SCHEDULED_MESSAGE_VIEW_SQL} WHERE m.organization_id = ? AND m.id = ?`, [row.organization_id, row.id])
  if (!current || current.status !== 'pending' || current.due_at === null || current.due_at > now) return 'not_due'
  const claim = await execute(db, `UPDATE scheduled_guest_messages SET status = 'sending', started_at = ?, updated_at = ? WHERE id = ? AND status = 'pending' AND updated_at = ?
    AND (template_id IS NULL OR EXISTS (SELECT 1 FROM message_templates t WHERE t.id = scheduled_guest_messages.template_id AND t.version = scheduled_guest_messages.template_version))`,
    [now, now, current.id, current.updated_at])
  if (claim.meta.changes !== 1) return 'not_due'
  if (current.conversation_id === null) {
    reportUnlistedFailure('INVALID_MESSAGE_BOOKING', new Error(`Scheduled message ${current.id} has no conversation`))
    await finishSend(db, env, current, { status: 'failed', reason: 'The scheduled message has no conversation to send through',
      error_code: 'INVALID_MESSAGE_BOOKING', error_field: 'conversation_id', message_id: null, sent_at: null })
    return 'failed'
  }
  return await deliverClaimed(db, env, { ...current, conversation_id: current.conversation_id, status: 'sending', started_at: now, updated_at: now })
}

/** Send a claimed row and record its outcome: sent, or the one failure with its reason. `resend`: a host asked for it again, with its reminder already read. */
async function deliverClaimed(db: DbClient, env: SendEnv, sending: ScheduledGuestMessageRow & { conversation_id: string; started_at: string }, resend?: { reminder: Awaited<ReturnType<typeof rentReminderMessage>>; body: string | null }): Promise<'sent' | 'failed' | 'not_due'> {
  const conversationId = sending.conversation_id
  const idempotencyKey = sendKey(sending)
  const shouldNotify = resend === undefined && sending.author_user_id === null
  let sent: Awaited<ReturnType<typeof sendScheduledGuestReply>>
  // A booking's reply operation records a send-later reply's own outcome; a session's send is recorded here.
  let session: Awaited<ReturnType<typeof readConversation>>
  try {
    session = await readConversation(db, sending.organization_id, conversationId)
    if (sending.author_user_id !== null) {
      const membership = await resolveMembership(env, { organizationId: sending.organization_id, userId: sending.author_user_id })
      if (!membership) messagingError(403, 'SEND_LATER_AUTHOR_NOT_MEMBER', 'Its author is no longer a member of this workspace', 'authorUserId')
      await assertConversationAccess(db, memberAccessPrincipal(membership, { env }), conversationId)
    }
    const isReminder = sending.booking_id !== null && sending.id.startsWith(rentReminderPrefix(sending.booking_id))
    const reminder = resend ? resend.reminder : isReminder
      ? await rentReminderMessage(db, env, sending.organization_id, sending.booking_id!, sending.id, sending.started_at) : null
    if (isReminder && !reminder) {
      await finishSend(db, env, sending, { status: 'skipped', reason: 'Rent reminder is no longer needed', error_code: null, error_field: null, message_id: null, sent_at: null })
      return 'not_due'
    }
    let body = resend?.body ?? reminder?.body ?? sending.body
    // What the body contains decides, not its template, which may have been deleted since; a member's own reply is sent as they wrote it.
    if (resend?.body == null && sending.author_user_id === null && hasGuestMessageVariables(body)) {
      const context = await readGuestMessageBooking(db, sending.organization_id, { query: 'br.id = ?', params: [sending.booking_id] })
      if (!context) throw new Error('This automatic message has no booking conversation')
      body = renderGuestMessage(body, context.booking, context.locale)
    }
    const retryMessageId = resend ? sending.message_id ?? undefined : undefined
    if (session?.kind === 'session') {
      const outcome = await deliverSessionReply(db, { conversation: session, actorUserId: sending.author_user_id, body, photos: [], idempotencyKey, retryMessageId, env }, appendChatMessage)
      if (outcome.ok) await publishConversationEvent(env, db, { conversationId, type: 'MESSAGE_CREATE', message: { id: outcome.message.id, sequence: outcome.message.sequence } })
      sent = outcome.ok ? { outcome: { ok: true, status: 200, message: outcome.message }, messageId: outcome.message.id }
        : { outcome, messageId: (await findMessageByDedupeKey(db, operationDedupeKey({ threadId: conversationId, idempotencyKey })))?.id ?? null }
    } else {
      // A Resend of a message its provider refused sends that recorded message again.
      sent = await sendScheduledGuestReply(db, { threadId: conversationId, organizationId: sending.organization_id, body, idempotencyKey, ...(reminder ? { facts: { links: reminder.links } } : {}),
        retryMessageId,
        ...(sending.author_user_id === null ? {} : { actorUserId: sending.author_user_id }), env })
    }
  } catch (error) {
    const entry = await findMessageByDedupeKey(db, operationDedupeKey({ threadId: conversationId, idempotencyKey }))
    // A send may already have committed before its publication failed. Keep
    // the sent outcome; the thrown error still fails the run for the caller.
    const latest = await queryFirst<ScheduledGuestMessageRow>(db, 'SELECT * FROM scheduled_guest_messages WHERE id = ?', [sending.id])
    if (latest?.status === 'skipped' || (latest?.status === 'sent' && latest.message_id === entry?.id)) throw error
    const code = failureCode(error)
    await finishSend(db, env, sending, { ...didNotSend(error instanceof Error ? error.message : String(error), code), message_id: entry?.id ?? null, sent_at: null }, shouldNotify)
    if (!(error instanceof HTTPError || error instanceof ChannexError)) throw error
    reportUnlistedFailure(code, error)
    return 'failed'
  }
  if (sent.outcome.ok) {
    if (sent.messageId === null) messagingError(500, 'SCHEDULED_MESSAGE_ENTRY_REQUIRED', 'The scheduled message was sent but its conversation message could not be read', 'messageId')
    // A member's reply operation records its own sent outcome, as it does for Inbox Retry.
    if (sending.author_user_id === null || session?.kind === 'session') await finishSend(db, env, sending, { status: 'sent', reason: null, error_code: null, error_field: null, message_id: sent.messageId, sent_at: new Date().toISOString() })
    return 'sent'
  }
  await finishSend(db, env, sending, { ...didNotSend('message' in sent.outcome ? sent.outcome.message : sent.outcome.reason, 'code' in sent.outcome ? sent.outcome.code : undefined), message_id: sent.messageId, sent_at: null }, shouldNotify)
  return 'failed'
}

/**
 * Resend: a message that failed, sent again now as it was saved, by whoever could cancel it:
 * one that never reached its conversation, or one in it that its provider refused. The claim
 * lets one Resend of a row run at a time; nothing retries it.
 */
export async function resendScheduledGuestMessage(db: DbClient, env: SendEnv, access: StayAccess, messageId: string, now = new Date().toISOString()) {
  const found = await queryFirst<ScheduledGuestMessageRow>(db, `${SCHEDULED_MESSAGE_VIEW_SQL} WHERE m.organization_id = ? AND m.id = ? AND m.task_id IS NULL`, [access.organizationId, messageId])
  if (!found || (found.author_user_id !== null && found.author_user_id !== access.actorId)) messagingError(404, 'SCHEDULED_MESSAGE_NOT_FOUND', 'This scheduled message does not exist or is not yours', 'scheduled_message_id')
  if (found.author_user_id === null && !access.manage) messagingError(403, 'MESSAGING_ROLE_REQUIRED', 'Only workspace managers can change automatic messages', 'permissions.operations.update')
  // A message sent to several people can have failed to any one of them.
  const bounced = found.status === 'sent' && found.message_id !== null && await queryFirst(db, `SELECT 1 FROM guest_thread_deliveries d
    WHERE d.message_id = ? AND d.purpose = 'scheduled_message' AND d.status = 'failed' AND NOT ${supersededDeliverySql('d')}`, [found.message_id])
  if (found.status === 'sending' || (found.status === 'sent' && !bounced)) throw new DeliveryAlreadyResentError()
  if ((found.status !== 'failed' && !bounced) || found.conversation_id === null) {
    messagingError(409, 'SCHEDULED_MESSAGE_NOT_RESENDABLE', 'Only a message that failed can be sent again', 'status')
  }
  const isReminder = found.booking_id !== null && found.id.startsWith(rentReminderPrefix(found.booking_id))
  const reminder = isReminder ? await rentReminderMessage(db, env, found.organization_id, found.booking_id!, found.id, now) : null
  if (isReminder && !reminder) messagingError(409, 'RENT_REMINDER_NOT_NEEDED', 'This rent reminder is no longer needed', 'status')
  const recorded = found.message_id === null ? null : await queryFirst<{ body: string | null }>(db,
    'SELECT body FROM messages WHERE organization_id = ? AND conversation_id = ? AND id = ?', [access.organizationId, found.conversation_id, found.message_id])
  if (found.message_id !== null && !recorded?.body?.trim()) messagingError(500, 'SCHEDULED_MESSAGE_ENTRY_REQUIRED', 'The message to send again could not be read', 'message_id')
  const claim = await execute(db, `UPDATE scheduled_guest_messages SET status = 'sending', started_at = ?, updated_at = ? WHERE organization_id = ? AND id = ? AND status = ? AND message_id IS ? AND updated_at = ?`,
    [now, now, access.organizationId, messageId, found.status, found.message_id, found.updated_at])
  if (claim.meta.changes !== 1) throw new DeliveryAlreadyResentError()
  await deliverClaimed(db, env, { ...found, conversation_id: found.conversation_id, status: 'sending', started_at: now, updated_at: now }, { reminder, body: recorded?.body ?? null })
  const saved = await queryFirst<ScheduledGuestMessageRow>(db, `${SCHEDULED_MESSAGE_VIEW_SQL} WHERE m.organization_id = ? AND m.id = ?`, [access.organizationId, messageId])
  if (!saved) messagingError(404, 'SCHEDULED_MESSAGE_NOT_FOUND', 'This scheduled message is not in the workspace', 'scheduled_message_id')
  return scheduledGuestMessage(saved)
}

/**
 * One business's outbox, sent when its hub wakes: every row that is due, each
 * on its own, then the exact time of the next one still waiting. A row that
 * could not be sent is recorded on the row; an error that is not the row's own
 * fails the wake, which Cloudflare runs again.
 */
export async function sendDueOutbox(db: DbClient, env: SendEnv, organizationId: string, now = new Date().toISOString()): Promise<{ sent: number; failed: number; next: string | null }> {
  const due = await queryAllPages<Pick<ScheduledGuestMessageRow, 'id' | 'organization_id' | 'booking_id' | 'author_user_id'> & { task_id: string | null }>(db,
    "SELECT id, organization_id, booking_id, author_user_id, task_id FROM scheduled_guest_messages WHERE organization_id = ? AND status = 'pending' AND due_at <= ? ORDER BY due_at, id", [organizationId, now])
  const counts = { sent: 0, failed: 0 }
  const failures: Error[] = []
  for (const row of due) {
    try {
      // A job's reminder or a task's start alert goes to the team, not to a guest, and is not one of the guest counts.
      if (row.task_id !== null) { await sendTaskSend(env, db, { ...row, task_id: row.task_id }, now); continue }
      const result = await sendScheduledGuestMessage(db, env, row, now)
      if (result !== 'not_due') counts[result] += 1
    } catch (error) {
      failures.push(new Error(`Scheduled message ${row.id} failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error }))
    }
  }
  // A guest message still pending has never reached delivery. Team alerts can
  // still be pending after an attempted send, so a failed wake leaves them alone.
  const next = await queryFirst<{ next: string | null }>(db, `SELECT MIN(due_at) AS next FROM scheduled_guest_messages
    WHERE organization_id = ? AND status = 'pending' AND (? = 0 OR task_id IS NULL OR due_at > ?)`, [organizationId, failures.length, now])
  if (failures.length) throw new BusinessWakeFailure(failures, `${failures.length} scheduled message operations of ${organizationId} failed (sent ${counts.sent}, failed ${counts.failed}): ${failures.map(error => error.message).join('; ')}`,
    next?.next == null ? null : Date.parse(next.next))
  return { ...counts, next: next?.next ?? null }
}
