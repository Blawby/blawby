import { HTTPError } from 'nitro'
import { STAY_CHANNELS, type StayChannel } from '~/shared/stay-channels'
import { platformText } from '~/shared/platform-locales'
import { automaticMessagesLink } from '~/shared/inbox-screen'
import { bookingEditorPath } from '~/shared/messages-contract'
import { addLocalDays, isValidCalendarDate, isValidInstant, isValidTimezone, localDateAt, localDateTimeToInstant, localPartsAt, MINUTE_TIME_PATTERN } from '~/utils/timezone'

/**
 * When an automatic message is sent, and for which offerings. check_in and
 * check_out are the start and end of whatever was booked: a stay's first and
 * last day, a consultation's, class's or table's start and end. offset_days and
 * an optional local_time name a calendar day at the event clock or a fixed
 * clock. offset_hours counts from the instant itself. product_ids names a
 * home, experience, consultation or restaurant's tables (BOOKING_RECORDS_SQL
 * offering_id).
 */
export const BOOKING_RECEIVED_DELAYS = [0, 1, 5] as const
export type BookingReceivedDelay = typeof BOOKING_RECEIVED_DELAYS[number]

export type GuestMessageSchedule = ({
  trigger: 'booking_received'
  delay_minutes: BookingReceivedDelay
} | {
  trigger: 'check_in' | 'check_out'
  offset_days: number
  local_time?: string
} | {
  trigger: 'check_in' | 'check_out'
  offset_hours: number
}) & { product_ids: string[]; channels?: StayChannel[]; send_if_booked_late?: true }

export const SCHEDULE_LIMITS = { offerings: 100, days: 365, hours: 72 } as const

export const SCHEDULED_FAILURE_CODES = [
  'THREAD_NOT_FOUND',
  'SOURCE_NOT_FOUND',
  'INVALID_MESSAGE_SOURCE',
  'INVALID_MESSAGING_DATA',
  'CONVERSATION_REQUIRED',
  'SEND_LATER_ACCESS_REVOKED',
  'GUEST_UNREACHABLE',
  'EMPTY_MESSAGE',
  'MISSING_IDEMPOTENCY_KEY',
  'INVALID_PHOTO',
  'IDEMPOTENCY_CONFLICT',
  'CHECK_IN_TIME_REQUIRED',
  'CHECK_OUT_TIME_REQUIRED',
  'INVALID_BOOKING_TIME',
  'INVALID_STAY_DATE',
  'INVALID_HOME_TIMEZONE',
  'SCHEDULE_TIME_IS_AMBIGUOUS',
  'SCHEDULE_TIME_DOES_NOT_EXIST',
  'MESSAGE_VARIABLE_BOOKING_REQUIRED',
  'MESSAGE_VARIABLE_VALUE_REQUIRED',
  'UNKNOWN_MESSAGE_VARIABLE',
  'INVALID_MESSAGE_TEMPLATE',
  'INVALID_DELIVERY_RESPONSE',
  'INVALID_PROVIDER_RESPONSE',
  'CHANNEX_REQUEST_FAILED',
  'CHANNEX_NOT_CONFIGURED',
  'CHANNEL_RECEIPT_INVALID',
  'CHANNEL_REPLY_FAILED',
  'CHANNEL_PHOTO_MESSAGE_INVALID',
  'CHANNEL_REPLY_INTENT_INVALID',
  'DELIVERY_FAILED',
  'SESSION_EMAIL_FAILED',
  'GUEST_EMAIL_REQUIRED',
  'SCHEDULED_MESSAGE_DELIVERY_FAILED',
] as const
export type ScheduledFailureCode = typeof SCHEDULED_FAILURE_CODES[number]

// The outbox stores typed scheduling and delivery failures separately from their diagnostic text.
/** The catalog sentence (cms.*) a host reads for each failure. */
export const SCHEDULED_CANCELLATION_REASONS = {
  cancelled_by_manager: 'scheduled_cancelled_by_manager',
  cancelled_by_author: 'scheduled_cancelled_by_author',
  template_deleted: 'scheduled_template_deleted',
  stay_cancelled: 'scheduled_stay_cancelled',
  booking_cancelled: 'scheduled_booking_cancelled',
  channel_removed: 'scheduled_channel_removed',
  offering_removed: 'scheduled_offering_removed',
  empty_session: 'scheduled_empty_session',
  shared_conversation: 'scheduled_shared_conversation',
  individual_conversations: 'scheduled_individual_conversations',
  stay_unconfirmed: 'scheduled_stay_unconfirmed',
  missing_check_in_instructions: 'scheduled_missing_check_in_instructions',
  missing_guest_conversation: 'scheduled_missing_guest_conversation',
  job_changed: 'scheduled_job_changed',
} as const
export type ScheduledCancellationCode = keyof typeof SCHEDULED_CANCELLATION_REASONS
/**
 * The catalog sentence for a cancellation. The check-in planner stores `stay_unconfirmed` for any stay that is not confirmed, so that a stay
 * confirmed again gets its message back; a stay that is cancelled reads as the reservation cancelled.
 */
export function scheduledCancellationReason(code: ScheduledCancellationCode, bookingCancelled: boolean) {
  return code === 'stay_unconfirmed' && bookingCancelled ? SCHEDULED_CANCELLATION_REASONS.stay_cancelled : SCHEDULED_CANCELLATION_REASONS[code]
}
export function isScheduledCancellationCode(value: unknown): value is ScheduledCancellationCode {
  return typeof value === 'string' && Object.hasOwn(SCHEDULED_CANCELLATION_REASONS, value)
}

/** The title the planner gives a home's check-in instructions; no template may take it. */
export const CHECK_IN_MESSAGE_TITLE = 'Check-in instructions'

export const SCHEDULED_FAILURE_REASONS: Record<ScheduledFailureCode, string> = {
  THREAD_NOT_FOUND: 'scheduled_failure_thread',
  SOURCE_NOT_FOUND: 'scheduled_failure_source',
  INVALID_MESSAGE_SOURCE: 'scheduled_failure_source_unconfirmed',
  INVALID_MESSAGING_DATA: 'scheduled_failure_saved_time',
  CONVERSATION_REQUIRED: 'scheduled_failure_conversation',
  SEND_LATER_ACCESS_REVOKED: 'scheduled_failure_access',
  GUEST_UNREACHABLE: 'scheduled_failure_recipient',
  EMPTY_MESSAGE: 'scheduled_failure_empty',
  MISSING_IDEMPOTENCY_KEY: 'scheduled_failure_schedule_again',
  INVALID_PHOTO: 'scheduled_failure_photo',
  IDEMPOTENCY_CONFLICT: 'scheduled_failure_duplicate',
  CHECK_IN_TIME_REQUIRED: 'scheduled_failure_start_time',
  CHECK_OUT_TIME_REQUIRED: 'scheduled_failure_end_time',
  INVALID_BOOKING_TIME: 'scheduled_failure_booking_time',
  INVALID_STAY_DATE: 'scheduled_failure_booking_date',
  INVALID_HOME_TIMEZONE: 'scheduled_failure_zone',
  SCHEDULE_TIME_IS_AMBIGUOUS: 'scheduled_failure_repeated_time',
  SCHEDULE_TIME_DOES_NOT_EXIST: 'scheduled_failure_missing_time',
  MESSAGE_VARIABLE_BOOKING_REQUIRED: 'scheduled_failure_variable_booking',
  MESSAGE_VARIABLE_VALUE_REQUIRED: 'scheduled_failure_variable_value',
  UNKNOWN_MESSAGE_VARIABLE: 'scheduled_failure_variable_unknown',
  INVALID_MESSAGE_TEMPLATE: 'scheduled_failure_template',
  INVALID_DELIVERY_RESPONSE: 'scheduled_failure_delivery_response',
  INVALID_PROVIDER_RESPONSE: 'scheduled_failure_channel_state',
  CHANNEX_REQUEST_FAILED: 'scheduled_failure_channel',
  CHANNEX_NOT_CONFIGURED: 'scheduled_failure_channel_state',
  CHANNEL_RECEIPT_INVALID: 'scheduled_failure_delivery_response',
  CHANNEL_REPLY_FAILED: 'scheduled_failure_channel',
  CHANNEL_PHOTO_MESSAGE_INVALID: 'scheduled_failure_channel_photo',
  CHANNEL_REPLY_INTENT_INVALID: 'scheduled_failure_channel_state',
  DELIVERY_FAILED: 'scheduled_failure_delivery',
  SESSION_EMAIL_FAILED: 'scheduled_failure_session_email',
  GUEST_EMAIL_REQUIRED: 'scheduled_failure_recipient',
  SCHEDULED_MESSAGE_DELIVERY_FAILED: 'automatic_check_sent_and_upcoming',
}

/**
 * What caused each failure. `delivery`: the provider call or the delivery itself failed, so sending the same message again can succeed.
 * `plan`: its template or time could not be turned into a message. `message`: the message itself cannot go. `recipient`: the guest's contact
 * details. `configuration`: the channel is not set up. `state`: the conversation, booking, sender's access or send record no longer allows it.
 */
const FAILURE_CAUSES: Record<ScheduledFailureCode, 'delivery' | 'plan' | 'message' | 'recipient' | 'configuration' | 'state'> = {
  INVALID_DELIVERY_RESPONSE: 'delivery', INVALID_PROVIDER_RESPONSE: 'delivery', CHANNEX_REQUEST_FAILED: 'delivery', CHANNEL_RECEIPT_INVALID: 'delivery',
  CHANNEL_REPLY_FAILED: 'delivery', CHANNEL_REPLY_INTENT_INVALID: 'delivery', DELIVERY_FAILED: 'delivery', SESSION_EMAIL_FAILED: 'delivery',
  SCHEDULED_MESSAGE_DELIVERY_FAILED: 'delivery',
  INVALID_MESSAGING_DATA: 'plan', CHECK_IN_TIME_REQUIRED: 'plan', CHECK_OUT_TIME_REQUIRED: 'plan', INVALID_BOOKING_TIME: 'plan', INVALID_STAY_DATE: 'plan',
  INVALID_HOME_TIMEZONE: 'plan', SCHEDULE_TIME_IS_AMBIGUOUS: 'plan', SCHEDULE_TIME_DOES_NOT_EXIST: 'plan', MESSAGE_VARIABLE_BOOKING_REQUIRED: 'plan',
  MESSAGE_VARIABLE_VALUE_REQUIRED: 'plan', UNKNOWN_MESSAGE_VARIABLE: 'plan', INVALID_MESSAGE_TEMPLATE: 'plan',
  EMPTY_MESSAGE: 'message', INVALID_PHOTO: 'message', CHANNEL_PHOTO_MESSAGE_INVALID: 'message',
  GUEST_UNREACHABLE: 'recipient', GUEST_EMAIL_REQUIRED: 'recipient',
  CHANNEX_NOT_CONFIGURED: 'configuration',
  THREAD_NOT_FOUND: 'state', SOURCE_NOT_FOUND: 'state', INVALID_MESSAGE_SOURCE: 'state', CONVERSATION_REQUIRED: 'state', SEND_LATER_ACCESS_REVOKED: 'state',
  MISSING_IDEMPOTENCY_KEY: 'state', IDEMPOTENCY_CONFLICT: 'state',
}

/** What caused a failure; `plan` means its message could not be made, so there is no text it would have sent. */
export function scheduledFailureCause(code: ScheduledFailureCode) {
  return FAILURE_CAUSES[code]
}

/** True when a row's automatic message changed or was deleted since the row was planned; m is the scheduled_guest_messages alias. */
export function scheduledTemplateChangedSql(alias: string): string {
  return `(${alias}.template_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM message_templates t WHERE t.id = ${alias}.template_id AND t.version = ${alias}.template_version))`
}

export type ScheduledFailureRemedy = 'resend' | 'edit_automatic_message' | 'open_listing' | 'open_booking' | 'open_connections' | 'reason'

/**
 * What a failed message offers, wherever it is shown or resent, by what caused it. A message whose provider call or delivery failed is
 * sent again by its host: Resend. Any other failure shows its reason and the action that fixes its cause where there is one: its
 * automatic message (an invalid plan, a changed template, an empty message), its listing, the booking with the guest's contact details,
 * or Connections. Otherwise the reason alone.
 */
export function scheduledFailureRemedy(row: { started_at: string | null; conversation_id: string | null; error_code: ScheduledFailureCode; template_changed: boolean
  template_id: string | null; product_id: string | null; booking_id: string | null }): ScheduledFailureRemedy {
  const cause = FAILURE_CAUSES[row.error_code]
  if (cause === 'delivery' && row.started_at !== null && row.conversation_id !== null && !row.template_changed) return 'resend'
  if (row.template_changed || cause === 'plan') return row.template_id ? 'edit_automatic_message' : row.product_id ? 'open_listing' : 'reason'
  if (cause === 'message') return row.template_id ? 'edit_automatic_message' : 'reason'
  if (cause === 'recipient') return row.booking_id ? 'open_booking' : 'reason'
  if (cause === 'configuration') return 'open_connections'
  return 'reason'
}

/** The control that fixes a failed message's cause, in the reader's words, or none when its reason is all there is. */
export function scheduledFailureFix(locale: string, slug: string, remedy: ScheduledFailureRemedy, row: { template_id: string | null; product_id: string | null; booking_id: string | null }): { label: string; to: string } | undefined {
  const org = encodeURIComponent(slug)
  if (remedy === 'edit_automatic_message' && row.template_id) return { label: platformText(locale, 'cms.edit_automatic_message'), to: `${automaticMessagesLink(slug).to}/${encodeURIComponent(row.template_id)}` }
  if (remedy === 'open_listing' && row.product_id) return { label: platformText(locale, 'cms.open_listing'), to: `/dashboard/${org}/products/${encodeURIComponent(row.product_id)}` }
  if (remedy === 'open_booking' && row.booking_id) return { label: platformText(locale, 'cms_metadata.today.open_booking'), to: bookingEditorPath(slug, row.booking_id) }
  if (remedy === 'open_connections') return { label: platformText(locale, 'cms.connections'), to: `/dashboard/${org}/integrations/airbnb` }
  return undefined
}

export function isScheduledFailureCode(value: unknown): value is ScheduledFailureCode {
  return typeof value === 'string' && (SCHEDULED_FAILURE_CODES as readonly string[]).includes(value)
}

export function messagingError(statusCode: number, code: string, message: string, field: string): never {
  throw new HTTPError({ statusCode, message, data: { code, field } })
}

export function messageText(value: unknown, field: string, maximum: number): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maximum) {
    messagingError(422, 'INVALID_MESSAGING_FIELD', `${field} must contain 1 to ${maximum} characters`, field)
  }
  return value.trim()
}

/**
 * An automatic message's schedule. A write must name one; a stored row read
 * back without one is returned as null for its reader to refuse.
 */
export function parseGuestMessageSchedule(value: unknown, stored = false): GuestMessageSchedule | null {
  const invalid = (message: string, field: string): never => messagingError(stored ? 500 : 422, stored ? 'INVALID_MESSAGE_TEMPLATE' : 'INVALID_MESSAGING_FIELD', message, field)
  if (value === null && stored) return null
  if (value === null || value === undefined) messagingError(422, 'MESSAGE_SCHEDULE_REQUIRED', 'An automatic message needs a schedule: when it is sent, and for which offerings', 'schedule')
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('Provide a schedule object', 'schedule')
  const schedule = value as Record<string, unknown>
  if (schedule.trigger !== 'booking_received' && schedule.trigger !== 'check_in' && schedule.trigger !== 'check_out') invalid('Choose booking_received, check_in, or check_out', 'schedule.trigger')
  const ids = schedule.product_ids as unknown[]
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > SCHEDULE_LIMITS.offerings || ids.some(id => typeof id !== 'string' || !id.trim() || id !== id.trim())) invalid('Select 1 to 100 offerings', 'schedule.product_ids')
  if (new Set(ids).size !== ids.length) invalid('Select each offering only once', 'schedule.product_ids')
  const channels = schedule.channels === null ? undefined : schedule.channels as StayChannel[] | undefined
  if (channels !== undefined && (!Array.isArray(channels) || !channels.length || channels.some(channel => !STAY_CHANNELS.includes(channel)) || new Set(channels).size !== channels.length)) {
    invalid('Select distinct booking channels or omit channels to include all', 'schedule.channels')
  }
  const scope = { product_ids: ids as string[], ...(channels === undefined ? {} : { channels: STAY_CHANNELS.filter(channel => channels.includes(channel)) }) }
  const only = (keys: string[]) => { if (Object.keys(schedule).some(key => ![...keys, 'trigger', 'product_ids', 'channels'].includes(key))) invalid('The schedule contains unsupported fields', 'schedule') }
  if (schedule.trigger === 'booking_received') {
    const delay = BOOKING_RECEIVED_DELAYS.find(value => value === schedule.delay_minutes)
    if (delay === undefined) return invalid('Choose on booking, 1 minute after, or 5 minutes after', 'schedule.delay_minutes')
    only(['delay_minutes'])
    return { trigger: 'booking_received', delay_minutes: delay, ...scope }
  }
  const trigger = schedule.trigger as 'check_in' | 'check_out'
  const late = schedule.send_if_booked_late
  if (late !== undefined && (trigger !== 'check_in' || typeof late !== 'boolean')) invalid('Late-booking delivery is available only for check-in messages', 'schedule.send_if_booked_late')
  const timingScope = { ...scope, ...(late === true ? { send_if_booked_late: true as const } : {}) }
  if ('offset_hours' in schedule) {
    if (typeof schedule.offset_hours !== 'number' || !Number.isInteger(schedule.offset_hours) || Math.abs(schedule.offset_hours) > SCHEDULE_LIMITS.hours) invalid('Choose from 72 hours before through 72 hours after', 'schedule.offset_hours')
    only(['offset_hours', 'send_if_booked_late'])
    return { trigger, offset_hours: schedule.offset_hours as number, ...timingScope }
  }
  if (typeof schedule.offset_days !== 'number' || !Number.isInteger(schedule.offset_days) || Math.abs(schedule.offset_days) > SCHEDULE_LIMITS.days) invalid(`Choose from ${SCHEDULE_LIMITS.days} days before through ${SCHEDULE_LIMITS.days} days after`, 'schedule.offset_days')
  const time = schedule.local_time
  if (time !== undefined && (typeof time !== 'string' || !MINUTE_TIME_PATTERN.test(time))) return invalid('Provide a local 24-hour HH:mm time', 'schedule.local_time')
  only(['offset_days', 'local_time', 'send_if_booked_late'])
  return { trigger, offset_days: schedule.offset_days as number, ...(time === undefined ? {} : { local_time: time }), ...timingScope }
}

/**
 * The start or end a schedule counts from: its local calendar day, and its
 * instant when the booking has one (a stay's needs its home's check-in or
 * checkout time).
 */
export interface ScheduleAnchor { date: string; instant: string | null }

function eventInstant(schedule: Exclude<GuestMessageSchedule, { trigger: 'booking_received' }>, anchor: ScheduleAnchor): Date {
  if (anchor.instant === null) {
    const eventName = schedule.trigger === 'check_in' ? 'check-in' : 'checkout'
    const timing = 'offset_hours' in schedule ? `to send a message hours ${schedule.offset_hours < 0 ? 'before' : 'after'} it`
      : 'to use its clock for a day-based message'
    messagingError(422, schedule.trigger === 'check_in' ? 'CHECK_IN_TIME_REQUIRED' : 'CHECK_OUT_TIME_REQUIRED',
      `Set the home’s ${eventName} time ${timing}`, schedule.trigger === 'check_in' ? 'home.check_in_time' : 'home.check_out_time')
  }
  if (!isValidInstant(anchor.instant)) messagingError(500, 'INVALID_BOOKING_TIME', 'The booking has an invalid start or end time', schedule.trigger)
  return new Date(anchor.instant)
}

function eventClock(instant: Date, timezone: string): string {
  const { hour, minute, second } = localPartsAt(instant, timezone)
  const time = [hour, minute, second].map(part => String(part).padStart(2, '0')).join(':')
  return time + instant.toISOString().slice(19, 23)
}

/** The installed date library owns timezone conversion and DST rejection. */
export function guestMessageDueAt(schedule: Exclude<GuestMessageSchedule, { trigger: 'booking_received' }>, anchors: { check_in: ScheduleAnchor; check_out: ScheduleAnchor }, timezone: string): string {
  const anchor = anchors[schedule.trigger]
  if (!isValidTimezone(timezone) || /^[+-]/.test(timezone)) messagingError(500, 'INVALID_HOME_TIMEZONE', 'Scheduled messages require the booking’s IANA timezone', 'timezone')
  if ('offset_hours' in schedule) {
    return new Date(eventInstant(schedule, anchor).getTime() + schedule.offset_hours * 3_600_000).toISOString()
  }
  if (!isValidCalendarDate(anchor.date)) messagingError(500, 'INVALID_STAY_DATE', 'The booking has an invalid calendar date', schedule.trigger)
  let time = schedule.local_time
  if (time === undefined) {
    const event = eventInstant(schedule, anchor)
    if (schedule.offset_days === 0) return event.toISOString()
    time = eventClock(event, timezone)
  }
  const day = addLocalDays(anchor.date, schedule.offset_days)
  try {
    return localDateTimeToInstant(day, time, timezone, 'reject').toISOString()
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    const earlier = localDateTimeToInstant(day, time, timezone, 'earlier')
    const repeated = localDateAt(earlier, timezone) === day && eventClock(earlier, timezone).slice(0, time.length) === time
    messagingError(422, repeated ? 'SCHEDULE_TIME_IS_AMBIGUOUS' : 'SCHEDULE_TIME_DOES_NOT_EXIST',
      `${time} ${repeated ? 'occurs twice' : 'does not exist'} on ${day} in ${timezone}; choose another time`, schedule.local_time === undefined ? 'schedule.offset_days' : 'schedule.local_time')
  }
}

export interface MessageListQuery { limit: number; offset: number }

export function parseMessageListQuery(query: Record<string, unknown>, allowed: readonly string[] = []): MessageListQuery {
  const unsupported = Object.keys(query).find(key => !['org', 'limit', 'offset', ...allowed].includes(key))
  if (unsupported) messagingError(400, 'INVALID_MESSAGING_QUERY', `Unsupported query parameter: ${unsupported}`, unsupported)
  const integer = (field: 'limit' | 'offset', minimum: number, maximum: number): number => {
    const value = query[field]
    if (typeof value !== 'string' || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < minimum || Number(value) > maximum) {
      messagingError(400, 'INVALID_MESSAGING_QUERY', `${field} must be an integer from ${minimum} to ${maximum}`, field)
    }
    return Number(value)
  }
  return { limit: integer('limit', 1, 100), offset: integer('offset', 0, Number.MAX_SAFE_INTEGER) }
}

export function messageListPage<T>(rows: T[], query: MessageListQuery) {
  const has_more = rows.length > query.limit
  return { items: rows.slice(0, query.limit), pagination: { ...query, has_more, next_offset: has_more ? query.offset + query.limit : null } }
}
