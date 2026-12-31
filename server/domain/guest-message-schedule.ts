import { HTTPError } from 'nitro'
import { STAY_CHANNELS, type StayChannel } from '~/shared/stay-channels'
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

export type BookingMessageSchedule = ({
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

/**
 * An automatic reply on the business's connected Instagram account or Facebook
 * Page (`provider` and `target_id`): to a comment holding
 * one of its `keywords`, with an optional `public_reply` under the comment, or
 * to a person's first direct message. The template's body is the private reply.
 */
export const SOCIAL_REPLY_PROVIDERS = ['instagram', 'facebook'] as const
export type SocialReplyProvider = typeof SOCIAL_REPLY_PROVIDERS[number]
export type SocialReplySchedule = ({ trigger: 'comment'; keywords: string[]; public_reply?: string }
  | { trigger: 'first_message' }) & { provider: SocialReplyProvider; target_id: string }
/** A stored template sent for bookings on a schedule: neither a quick reply nor an Instagram or Facebook reply. */
export const BOOKING_SCHEDULE_SQL = "schedule_json IS NOT NULL AND json_extract(schedule_json, '$.trigger') IN ('booking_received', 'check_in', 'check_out')"

export type GuestMessageSchedule = BookingMessageSchedule | SocialReplySchedule

export function isSocialReplySchedule(schedule: GuestMessageSchedule): schedule is SocialReplySchedule {
  return schedule.trigger === 'comment' || schedule.trigger === 'first_message'
}

export const SCHEDULE_LIMITS = { offerings: 100, days: 365, hours: 72, keywords: 50, keyword: 100, public_reply: 2000 } as const
/** Instagram: "Message text must be UTF-8 and be a 1000 bytes or less." (Instagram messaging API). */
export const INSTAGRAM_MESSAGE_BYTES = 1000

/** The catalog sentence (cms.*) a host reads for each cancellation. */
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
  job_reminder_passed: 'scheduled_job_reminder_passed',
  rent_reminder_not_needed: 'scheduled_rent_reminder_not_needed',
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
  if (value === null || value === undefined) messagingError(422, 'MESSAGE_SCHEDULE_REQUIRED', 'Choose when the automatic message is sent', 'schedule')
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('Provide a schedule object', 'schedule')
  const schedule = value as Record<string, unknown>
  if (schedule.trigger === 'comment' || schedule.trigger === 'first_message') return parseSocialReplySchedule(schedule, invalid)
  if (schedule.trigger !== 'booking_received' && schedule.trigger !== 'check_in' && schedule.trigger !== 'check_out') invalid('Choose when the automatic message is sent', 'schedule.trigger')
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

function parseSocialReplySchedule(schedule: Record<string, unknown>, invalid: (message: string, field: string) => never): SocialReplySchedule {
  const { provider, target_id } = schedule
  if (provider !== 'instagram' && provider !== 'facebook') invalid('Choose Instagram or Facebook', 'schedule.provider')
  if (typeof target_id !== 'string' || !target_id.trim() || target_id !== target_id.trim()) invalid('Choose a connected account', 'schedule.target_id')
  const allowed = schedule.trigger === 'comment' ? ['trigger', 'provider', 'target_id', 'keywords', 'public_reply'] : ['trigger', 'provider', 'target_id']
  if (Object.keys(schedule).some(key => !allowed.includes(key))) invalid('The schedule contains unsupported fields', 'schedule')
  if (schedule.trigger === 'first_message') return { trigger: 'first_message', provider, target_id }
  const keywords = schedule.keywords
  if (!Array.isArray(keywords) || !keywords.length || keywords.length > SCHEDULE_LIMITS.keywords
    || keywords.some(word => typeof word !== 'string' || !word.trim() || word.trim().length > SCHEDULE_LIMITS.keyword || !commentWords(word).length)) {
    invalid(`Add 1 to ${SCHEDULE_LIMITS.keywords} words, each up to ${SCHEDULE_LIMITS.keyword} characters`, 'schedule.keywords')
  }
  const words = (keywords as string[]).map(word => word.trim())
  if (new Set(words.map(word => commentWords(word).join(' '))).size !== words.length) invalid('Add each word only once', 'schedule.keywords')
  const publicReply = schedule.public_reply
  if (publicReply !== undefined && publicReply !== null && (typeof publicReply !== 'string' || !publicReply.trim() || publicReply.trim().length > SCHEDULE_LIMITS.public_reply)) {
    invalid(`The public reply must contain 1 to ${SCHEDULE_LIMITS.public_reply} characters`, 'schedule.public_reply')
  }
  return { trigger: 'comment', provider, target_id, keywords: words, ...(typeof publicReply === 'string' ? { public_reply: publicReply.trim() } : {}) }
}

/**
 * A text's words as Unicode's word segmentation reads them (Intl.Segmenter,
 * which divides Thai, Japanese and Chinese without spaces too), compared without
 * case or compatibility forms.
 */
const wordSegmenter = new Intl.Segmenter('und', { granularity: 'word' })

function commentWords(text: string): string[] {
  return Array.from(wordSegmenter.segment(text.normalize('NFKC').toLowerCase()))
    .filter(segment => segment.isWordLike).map(segment => segment.segment)
}

/** Whether a comment holds one of the words (or phrases) whole: "menu" answers "the menu?" and not "menus". */
export function commentHasKeyword(text: string, keywords: readonly string[]): boolean {
  const words = commentWords(text)
  return keywords.some(keyword => {
    const wanted = commentWords(keyword)
    return words.some((_, start) => wanted.every((word, offset) => words[start + offset] === word))
  })
}

/**
 * The start or end a schedule counts from: its local calendar day, and its
 * instant when the booking has one (a stay's needs its home's check-in or
 * checkout time).
 */
export interface ScheduleAnchor { date: string; instant: string | null }

function eventInstant(schedule: Exclude<BookingMessageSchedule, { trigger: 'booking_received' }>, anchor: ScheduleAnchor): Date {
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
export function guestMessageDueAt(schedule: Exclude<BookingMessageSchedule, { trigger: 'booking_received' }>, anchors: { check_in: ScheduleAnchor; check_out: ScheduleAnchor }, timezone: string): string {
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
