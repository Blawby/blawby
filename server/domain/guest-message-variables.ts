import { executeBatch, type BatchQuery, type DbClient } from '~/server/db'
import { sourceLocaleFromRows, sourceLocaleQuery } from '~/server/utils/localization'
import { stayGuestFirstName } from '~/shared/bookings'
import { calendarDayOffset } from '~/shared/calendar-date'
import { formatPostalAddress, parsePostalAddress } from '~/utils/postal-address'
import { formatCalendarDate, formatTimestamp } from '~/utils/timezone'
import { messagingError } from './guest-message-schedule'
import { bookedRecordWindow, BOOKING_RECORDS_SQL, type BookedRecord } from './requests'

export const GUEST_MESSAGE_VARIABLES = [
  'guest_first_name', 'guest_name', 'address', 'nights',
  'checkin_date', 'checkin_time', 'checkout_date', 'checkout_time',
] as const
type Variable = typeof GUEST_MESSAGE_VARIABLES[number]

const tokenPattern = /\{\{([^{}]*)\}\}/g

export function hasGuestMessageVariables(body: string): boolean {
  return body.search(tokenPattern) !== -1
}

export function guestMessageVariables(body: string): Variable[] {
  return Array.from(body.matchAll(tokenPattern), ([token, name]) => {
    const key = name!.trim() as Variable
    if (!GUEST_MESSAGE_VARIABLES.includes(key)) messagingError(422, 'UNKNOWN_MESSAGE_VARIABLE', `Unknown message variable ${token}`, 'body')
    return key
  })
}

export interface GuestMessageBooking extends Pick<BookedRecord, 'id' | 'starts_at' | 'ends_at' | 'timezone' | 'unit'> {
  guest_name: string | null
  guest_locale: string | null
  address: string | null
}

export async function readGuestMessageBooking(db: DbClient, organizationId: string, selection: BatchQuery) {
  const [bookings, sourceLocale] = await executeBatch(db, [{
    query: `SELECT br.id, br.starts_at, br.ends_at, br.timezone, br.unit, l.address,
      json_extract(c.payload_json, '$.guest.name') AS guest_name, json_extract(c.payload_json, '$.guest.locale') AS guest_locale
      FROM ${BOOKING_RECORDS_SQL} br
      JOIN conversations c ON c.id = br.conversation_id AND c.organization_id = br.organization_id
      LEFT JOIN business_locations l ON l.id = br.location_id AND l.organization_id = br.organization_id
      WHERE br.organization_id = ? AND ${selection.query}`,
    params: [organizationId, ...(selection.params ?? [])],
  }, sourceLocaleQuery(organizationId)], { operation: 'Read automatic message variables' })
  const booking = bookings!.results[0] as GuestMessageBooking | undefined
  return booking ? { booking, locale: booking.guest_locale ?? sourceLocaleFromRows(organizationId, sourceLocale!.results).locale } : null
}

export function renderGuestMessage(body: string, booking: GuestMessageBooking, locale: string): string {
  const { start, end } = bookedRecordWindow(booking)
  const time = (instant: string | null) => instant === null ? null : formatTimestamp(instant, locale, booking.timezone, { timeStyle: 'short' })
  const values: Record<Variable, () => string | null> = {
    guest_first_name: () => stayGuestFirstName(booking.guest_name),
    guest_name: () => booking.guest_name,
    address: () => formatPostalAddress(parsePostalAddress(booking.address)),
    nights: () => booking.unit === 'nights' ? new Intl.NumberFormat(locale).format(calendarDayOffset(start.date, end.date)) : null,
    checkin_date: () => formatCalendarDate(start.date, locale),
    checkin_time: () => time(start.instant),
    checkout_date: () => formatCalendarDate(end.date, locale),
    checkout_time: () => time(end.instant),
  }
  const variables = guestMessageVariables(body)
  let index = 0
  return body.replaceAll(tokenPattern, token => {
    const value = values[variables[index++]!]()
    if (!value?.trim()) messagingError(422, 'MESSAGE_VARIABLE_VALUE_REQUIRED', `The booking has no value for ${token}`, 'body')
    return value
  })
}
