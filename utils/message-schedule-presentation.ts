import { BOOKING_RECEIVED_DELAYS, SCHEDULE_LIMITS, type BookingReceivedDelay, type GuestMessageSchedule } from '~/server/domain/guest-message-schedule'
import { platformText } from '~/shared/platform-locales'

type Words = 'stay' | 'consultation' | 'reservation' | 'booking'

/**
 * Which words a business's schedules use: a place to stay checks in and out in its home's time zone; anything else is its booking's own noun
 * (a legal practice's consultation, a restaurant's reservation, a booking) starting and ending.
 */
function scheduleWords(vertical: string | null): Words {
  return vertical === 'lodging' ? 'stay' : vertical === 'service' ? 'consultation' : vertical === 'restaurant' ? 'reservation' : 'booking'
}

/**
 * The words a schedule is described with, in the reader's language. Each is a whole phrase from the catalog, so a schedule reads as its parts side by side
 * ("Check-in · 2 days before · At 15:00 · Home’s time zone") rather than English joined around translated words.
 */
function scheduleVocabulary(vertical: string | null, locale: string) {
  const words = scheduleWords(vertical)
  const t = (key: string, values?: Record<string, string>) => platformText(locale, `cms.schedule_${words}_${key}`, values)
  const received = (delay: BookingReceivedDelay) => delay === 0 ? t('received_now')
    : t('received', { value_1: new Intl.NumberFormat(locale, { style: 'unit', unit: 'minute', unitDisplay: 'long' }).format(delay) })
  return { received, check_in: t('start_label'), check_out: t('end_label'), zone: t('zone'), scope: t('scope') }
}

type ScheduleTrigger = { trigger: 'booking_received'; delay_minutes: BookingReceivedDelay } | { trigger: 'check_in' | 'check_out' }

export function messageScheduleTriggerValue(schedule: ScheduleTrigger): string {
  return schedule.trigger === 'booking_received' && schedule.delay_minutes !== 5
    ? `booking_received:${schedule.delay_minutes}` : schedule.trigger
}

/** How far from its moment a message is sent: "2 days before", "1 hour after", or the moment itself. */
function offsetLabel(unit: 'day' | 'hour', locale: string) {
  const duration = new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' })
  return (value: number) => value === 0
    ? platformText(locale, unit === 'day' ? 'cms.automatic_offset_on_day' : 'cms.automatic_offset_at_event')
    : platformText(locale, value < 0 ? 'cms.automatic_offset_before' : 'cms.automatic_offset_after', { value_1: duration.format(Math.abs(value)) })
}

export function messageScheduleLabel(schedule: GuestMessageSchedule, vertical: string | null, locale: string): string {
  const words = scheduleVocabulary(vertical, locale)
  if (schedule.trigger === 'booking_received') return words.received(schedule.delay_minutes)
  const moment = words[schedule.trigger]
  const timing = 'offset_hours' in schedule ? [offsetLabel('hour', locale)(schedule.offset_hours)]
    : [offsetLabel('day', locale)(schedule.offset_days), schedule.local_time === undefined
      ? platformText(locale, 'cms.schedule_event_clock')
      : platformText(locale, 'cms.schedule_at_value_1', { value_1: schedule.local_time }), words.zone]
  return [moment, ...timing, ...(schedule.send_if_booked_late ? [platformText(locale, 'cms.send_if_booked_late')] : [])].join(' · ')
}

/** The moments a message can follow and how far from each, in the vertical's words and the reader's language. */
export function scheduleChoices(vertical: string | null, locale: string) {
  const words = scheduleVocabulary(vertical, locale)
  const offsets = (unit: 'day' | 'hour', maximum: number) => {
    const label = offsetLabel(unit, locale)
    return Array.from({ length: 2 * maximum + 1 }, (_, index) => {
      const value = index - maximum
      return { value, label: label(value) }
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
      { value: 'check_in', label: words.check_in, body: { 'schedule.trigger': 'check_in' } },
      { value: 'check_out', label: words.check_out, body: { 'schedule.trigger': 'check_out' } },
    ],
    days: offsets('day', SCHEDULE_LIMITS.days),
    hours: offsets('hour', SCHEDULE_LIMITS.hours),
  }
}
