import { BOOKING_RECEIVED_DELAYS, SCHEDULE_LIMITS, type BookingReceivedDelay, type GuestMessageSchedule } from '~/server/domain/guest-message-schedule'
import { platformText } from '~/shared/platform-locales'

type Words = 'stay' | 'consultation' | 'reservation' | 'booking'

/**
 * Which words a business's schedules use: a place to stay checks in and out in its home's time zone; anything else is its booking's own noun
 * (a legal practice's consultation, a restaurant's reservation, a booking) starting and ending.
 */
export function scheduleWords(vertical: string | null): Words {
  return vertical === 'lodging' ? 'stay' : vertical === 'service' ? 'consultation' : vertical === 'restaurant' ? 'reservation' : 'booking'
}

/**
 * The words a schedule is described with, in the reader's language. Each is a whole phrase from the catalog, so a schedule reads as its parts side by side
 * ("2 days before", "check-in", "10:00 AM") rather than English joined around translated words.
 */
function scheduleVocabulary(vertical: string | null, locale: string) {
  const words = scheduleWords(vertical)
  const t = (key: string, values?: Record<string, string>) => platformText(locale, `cms.schedule_${words}_${key}`, values)
  const received = (delay: BookingReceivedDelay) => delay === 0 ? t('received_now')
    : t('received', { value_1: new Intl.NumberFormat(locale, { style: 'unit', unit: 'minute', unitDisplay: 'long' }).format(delay) })
  // A moment named inside a sentence takes the language's own casing there ("1 day before check-in"); as a choice it is a label ("Check-in").
  return { received, check_in: t('start_label'), check_out: t('end_label'), in_sentence: { check_in: t('start_phrase'), check_out: t('end_phrase') }, scope: t('scope') }
}

type ScheduleTrigger = { trigger: 'booking_received'; delay_minutes: BookingReceivedDelay } | { trigger: 'check_in' | 'check_out' }

export function messageScheduleTriggerValue(schedule: ScheduleTrigger): string {
  return schedule.trigger === 'booking_received' && schedule.delay_minutes !== 5
    ? `booking_received:${schedule.delay_minutes}` : schedule.trigger
}

/** How far from its moment a message is sent, as a choice ("2 days before", "On the day") and inside a sentence ("2 days before", "Day of"). */
function offsetNames(unit: 'day' | 'hour', locale: string) {
  const duration = new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' })
  return (value: number) => {
    const key = value < 0 ? 'before' : value > 0 ? 'after' : unit === 'day' ? 'on_day' : 'at_event'
    const words: Record<string, string> = value === 0 ? {} : { value_1: duration.format(Math.abs(value)) }
    return { label: platformText(locale, `cms.automatic_offset_${key}`, words), sentence_label: platformText(locale, `cms.quick_schedule_${key}`, words) }
  }
}

/** When a scheduled message is sent, as Airbnb says it: "1 day before check-in at 10:00 AM", "Day of checkout at 12:00 PM", "Immediately after a guest books"; or what an Instagram or Facebook reply answers. */
export function messageScheduleLabel(schedule: GuestMessageSchedule, vertical: string | null, locale: string): string {
  if (schedule.trigger === 'comment') return platformText(locale, 'cms.comment_reply_schedule', { value_1: new Intl.ListFormat(locale, { type: 'disjunction' }).format(schedule.keywords) })
  if (schedule.trigger === 'first_message') return platformText(locale, 'cms.first_message_reply_schedule')
  const words = scheduleVocabulary(vertical, locale)
  if (schedule.trigger === 'booking_received') return words.received(schedule.delay_minutes)
  const offset = 'offset_hours' in schedule ? offsetNames('hour', locale)(schedule.offset_hours) : offsetNames('day', locale)(schedule.offset_days)
  const values = { value_1: offset.sentence_label, value_2: words.in_sentence[schedule.trigger] }
  return 'offset_days' in schedule && schedule.local_time !== undefined
    ? platformText(locale, 'cms.quick_schedule_sentence', { ...values, value_3: new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(new Date('2000-01-01T' + schedule.local_time + ':00Z')) })
    : platformText(locale, 'cms.quick_schedule_relative_sentence', values)
}

/** The moments a message can follow and how far from each, in the vertical's words and the reader's language. */
export function scheduleChoices(vertical: string | null, locale: string) {
  const words = scheduleVocabulary(vertical, locale)
  const offsets = (unit: 'day' | 'hour', maximum: number) => {
    const names = offsetNames(unit, locale)
    return Array.from({ length: 2 * maximum + 1 }, (_, index) => {
      const value = index - maximum
      return { value, ...names(value) }
    })
  }
  return {
    scope: words.scope,
    triggers: [
      ...BOOKING_RECEIVED_DELAYS.map(delay => ({
        value: messageScheduleTriggerValue({ trigger: 'booking_received', delay_minutes: delay }),
        label: words.received(delay),
        body: { 'schedule.trigger': 'booking_received', 'schedule.delay_minutes': delay },
      })),
      { value: 'check_in', label: words.check_in, sentence_label: words.in_sentence.check_in, body: { 'schedule.trigger': 'check_in' } },
      { value: 'check_out', label: words.check_out, sentence_label: words.in_sentence.check_out, body: { 'schedule.trigger': 'check_out' } },
    ],
    days: offsets('day', SCHEDULE_LIMITS.days),
    hours: offsets('hour', SCHEDULE_LIMITS.hours),
  }
}
