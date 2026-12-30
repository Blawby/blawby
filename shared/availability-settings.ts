// The calendar's Settings sheet, in Airbnb's shape: every setting is a card
// that shows its value and opens a picker of a few choices, and each choice
// is one value of a field the policy already has.
import { WEEKDAYS, type OpeningHours } from '~/shared/reservation-hours'
import { platformText } from '~/shared/platform-locales'

const HOUR = 60
const DAY = 24 * HOUR

/**
 * The one cancellation rule for every reservation, class and consultation,
 * Airbnb's 1-day policy (airbnb.com/help/article/1565): a full refund until 24
 * hours before the start.
 */
export const FREE_CANCELLATION_MINUTES = DAY

/**
 * How long before the start a class's or consultation's free cancellation
 * closes: its advance notice, never less than the 1-day rule. A table
 * reservation passes null: its notice governs booking only.
 */
export function freeCancellationNoticeMinutes(advanceNoticeMinutes: number | null): number {
  return Math.max(FREE_CANCELLATION_MINUTES, advanceNoticeMinutes ?? 0)
}

export function freeCancellationUntil(startsAt: string, advanceNoticeMinutes: number | null): string {
  return new Date(Date.parse(startsAt) - freeCancellationNoticeMinutes(advanceNoticeMinutes) * 60_000).toISOString()
}

/** A start inside the advance notice is not offered, and a guest's own cancellation closes there too. */
export function outsideNotice(startsAt: string, advanceNoticeMinutes: number | null, now = Date.now()): boolean {
  return Date.parse(startsAt) > now + (advanceNoticeMinutes ?? 0) * 60_000
}

/** "24 hours", "2 days": a notice in the guest's language. One day reads as the 24 hours guests already know. */
export function noticeDuration(minutes: number, locale: string): string {
  const [value, unit] = minutes > DAY && minutes % DAY === 0 ? [minutes / DAY, 'day'] : minutes % HOUR === 0 ? [minutes / HOUR, 'hour'] : [minutes, 'minute']
  return new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' }).format(value)
}

/** How far ahead a guest must book: Airbnb's choices, with hours where a table needs them. */
export const NOTICE_MINUTES = [0, 2 * HOUR, DAY, 2 * DAY, 3 * DAY, 7 * DAY] as const

export function noticeOptions(locale: string) {
  return NOTICE_MINUTES.map(value => ({
    value, label: value === 0 ? platformText(locale, 'cms.no_notice') : noticeDuration(value, locale),
    ...value === 0 ? { description: platformText(locale, 'cms.bookings_are_taken_right_up_to_the_start') }
      : value === 2 * HOUR ? { description: platformText(locale, 'cms.slots_starting_within_value_1_are_not_offered', { value_1: noticeDuration(value, locale) }) } : {},
  }))
}

export function noticeSummary(minutes: number | null | undefined, locale: string): string {
  const value = minutes ?? 0
  return value === 0 ? platformText(locale, 'cms.no_notice_needed') : platformText(locale, 'cms.at_least_value_1', { value_1: noticeDuration(value, locale) })
}

/** "Mon–Sat · Closed Sun", the way Airbnb's card states a value in one line. */
export function hoursSummary(hours: OpeningHours, locale: string): string {
  if (!hours) return platformText(locale, 'cms.not_set')
  const open = new Set(hours.periods.map(period => period.open.day))
  if (open.size === 7 || hours.periods.some(period => !period.close)) return platformText(locale, 'cms.open_every_day')
  if (open.size === 0) return platformText(locale, 'cms.closed_every_day')
  // Day 0 is Sunday, as in the hours; 2023-01-01 was a Sunday.
  const short = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' })
  const closed = WEEKDAYS.map((_, day) => day).filter(day => !open.has(day)).map(day => short.format(Date.UTC(2023, 0, 1 + day)))
  return platformText(locale, 'cms.open_value_1_days_closed_value_2', { value_1: open.size, value_2: new Intl.ListFormat(locale, { style: 'short', type: 'unit' }).format(closed) })
}

