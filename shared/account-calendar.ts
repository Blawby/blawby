import { getDayOfWeek, type CalendarDate } from '@internationalized/date'
import type { DashboardDocumentLink } from './dashboard-presentation'

export const ACCOUNT_CALENDAR_PATH = '/dashboard/account/calendar'
export const ACCOUNT_CALENDAR_ENDPOINT = '/api/account/agenda'
export type CalendarMode = 'month' | 'year' | 'list'

export function accountCalendarLink(path = ACCOUNT_CALENDAR_PATH): DashboardDocumentLink {
  return { to: path, document: { kind: 'catalog_screen', endpoint: ACCOUNT_CALENDAR_ENDPOINT + '?' + new URLSearchParams({ path }) } }
}

/** Six weeks starting on Sunday, including the visible dates outside the displayed month. */
export function calendarMonthCells(first: CalendarDate) {
  const start = first.subtract({ days: getDayOfWeek(first, 'en-US') })
  return Array.from({ length: 42 }, (_, index) => {
    const date = start.add({ days: index })
    return { key: date.toString(), number: date.day, inMonth: date.month === first.month }
  })
}
