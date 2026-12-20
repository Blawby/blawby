import { parseDate } from '@internationalized/date'
import { calendarMonthCells } from './account-calendar'
import { addLocalDays, localDateAt } from '../utils/timezone'

/**
 * A year is twelve mini-months, three to a row on a phone as Airbnb's and four on a desktop window. Each day is its number; a night held
 * draws a line under it, and a day with a timed booking or a post a dot. The server's first frame and the live screen take every size here.
 */
export const yearVisual = {
  desktopWidth: 1024, columns: { phone: 3, desktop: 4 },
  monthGap: 16, monthGutter: 8, monthRowGap: 3,
  monthLabel: { minHeight: 36, fontSize: 14, fontWeight: '600' as const },
  weekday: { fontSize: 9, lineHeight: 12, paddingVertical: 2 },
  day: { height: 20, number: 14, fontSize: 9, radius: 7, cellRadius: 3 },
  booked: { top: 16, height: 3 },
  scheduled: { top: 15, size: 4 },
}

/**
 * The one rule for a booked day in a year, Airbnb's: a night held. A stay marks every night from check-in to the night before check-out;
 * the check-out day is not marked, since the night ending on it belongs to the stay and the day is free for the next guest.
 */
export function heldNights(checkIn: string, checkOut: string): string[] {
  const nights: string[] = []
  for (let night = checkIn; night < checkOut; night = addLocalDays(night, 1)) nights.push(night)
  return nights
}

export function yearColumns(width: number) {
  return width >= yearVisual.desktopWidth ? yearVisual.columns.desktop : yearVisual.columns.phone
}

export interface YearMonth { key: string; booked: readonly number[]; scheduled: readonly number[]; unavailable: readonly number[] }

/** A mini-month's 42 days from its key, each with what it holds, by the day of the month the document lists. */
export function yearMonthDays(month: YearMonth) {
  const booked = new Set(month.booked), scheduled = new Set(month.scheduled), unavailable = new Set(month.unavailable)
  return calendarMonthCells(parseDate(month.key + '-01')).map(cell => ({
    date: cell.key, number: cell.number, in_month: cell.inMonth,
    booked: cell.inMonth && booked.has(cell.number), scheduled: cell.inMonth && scheduled.has(cell.number), unavailable: cell.inMonth && unavailable.has(cell.number),
  }))
}

/** A day's address: the document's `day_to` with YYYY-MM-DD for the day and YYYY-MM for its month. */
export function yearDayAddress(template: string, date: string) {
  return template.replaceAll('YYYY-MM-DD', date).replaceAll('YYYY-MM', date.slice(0, 7))
}

/** What a reader hears on a day: its date, then whether it is booked, has something scheduled, or is blocked. */
export function yearDayLabel(date: string, locale: string, day: { booked: boolean; scheduled: boolean; unavailable: boolean }, labels: { booked: string; scheduled: string; blocked: string }) {
  const name = new Intl.DateTimeFormat(locale, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' }).format(new Date(date + 'T00:00:00Z'))
  return [name, day.booked && labels.booked, day.scheduled && labels.scheduled, day.unavailable && labels.blocked].filter(Boolean).join(', ')
}

/**
 * The date a calendar marks as today: the document's (a home's own, or the reader's when the request named their zone), else the reader's
 * device date. The server's first frame has no device, so it marks the document's or none.
 */
export function markedToday(today: string | undefined) {
  return today ?? localDateAt(new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone)
}
