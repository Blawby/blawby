import { SCHEDULE_LIMITS, type GuestMessageSchedule } from '~/server/domain/guest-message-schedule'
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
export function scheduleVocabulary(vertical: string | null, locale: string) {
  const words = scheduleWords(vertical)
  const t = (key: string) => platformText(locale, `cms.schedule_${words}_${key}`)
  return { received: t('received'), check_in: t('start_label'), check_out: t('end_label'), zone: t('zone'), scope: t('scope') }
}

/** How far from its moment a message is sent: "2 days before", "1 hour after", or the moment itself. */
function offsetLabel(unit: 'day' | 'hour', value: number, locale: string) {
  if (value === 0) return platformText(locale, unit === 'day' ? 'cms.schedule_on_the_day' : 'cms.schedule_at_the_event')
  return platformText(locale, `cms.schedule_count_${unit}_${value < 0 ? 'before' : 'after'}`, { count: Math.abs(value) })
}

export function messageScheduleLabel(schedule: GuestMessageSchedule, vertical: string | null, locale: string): string {
  const words = scheduleVocabulary(vertical, locale)
  if (schedule.trigger === 'booking_received') return words.received
  const moment = words[schedule.trigger]
  if ('offset_hours' in schedule) return [moment, offsetLabel('hour', schedule.offset_hours, locale)].join(' · ')
  return [moment, offsetLabel('day', schedule.offset_days, locale), platformText(locale, 'cms.schedule_at_value_1', { value_1: schedule.local_time }), words.zone].join(' · ')
}

/** The moments a message can follow and how far from each, in the vertical's words and the reader's language. */
export function scheduleChoices(vertical: string | null, locale: string) {
  const words = scheduleVocabulary(vertical, locale)
  const offsets = (unit: 'day' | 'hour', maximum: number) => Array.from({ length: 2 * maximum + 1 }, (_, index) => ({ value: index - maximum, label: offsetLabel(unit, index - maximum, locale) }))
  return {
    scope: words.scope,
    triggers: [
      { id: 'booking_received', label: words.received },
      { id: 'check_in', label: words.check_in },
      { id: 'check_out', label: words.check_out },
    ] as const,
    days: offsets('day', SCHEDULE_LIMITS.days),
    hours: offsets('hour', SCHEDULE_LIMITS.hours),
  }
}
