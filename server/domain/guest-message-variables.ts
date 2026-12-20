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
  'checkin_date', 'checkin_time', 'checkout_date', 'checkout_time', 'attorney_name', 'party_size',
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

export function guestMessageInsertions(body: string, label: (variable: Variable) => string): Array<{ value: string; label: string }> {
  const variables = guestMessageVariables(body)
  return Array.from(body.matchAll(tokenPattern), ([value], index) => ({ value, label: label(variables[index]!) }))
}

export interface GuestMessageBooking extends Pick<BookedRecord, 'id' | 'starts_at' | 'ends_at' | 'timezone' | 'unit'> {
  guest_name: string | null
  guest_locale: string | null
  address: string | null
  attorney_name?: string | null
  party_size?: number | null
}

const variableColumns = { address: 'l.address', party_size: 'br.party_size', attorney_name: 'attorney.name',
  guest_name: "json_extract(c.payload_json, '$.guest.name')", guest_locale: "json_extract(c.payload_json, '$.guest.locale')" }
const variableContextSql = Object.entries(variableColumns).map(([key, column]) => `${column} AS ${key}`).join(', ')
const bookingColumns = { id: 'br.id', starts_at: 'br.starts_at', ends_at: 'br.ends_at', timezone: 'br.timezone', unit: 'br.unit', ...variableColumns }
const variableJoinsSql = (location: string) => `LEFT JOIN business_locations l ON l.id = ${location} AND l.organization_id = c.organization_id
      LEFT JOIN member assigned ON assigned.id = br.assigned_member_id AND assigned.organizationId = br.organization_id AND br.product_kind = 'service'
      LEFT JOIN user attorney ON attorney.id = assigned.userId`

export function conversationMessageVariablesQuery(access: BatchQuery): BatchQuery {
  return { query: `WITH authorized AS MATERIALIZED (${access.query})
    SELECT COALESCE(br.id, ps.id) AS id, COALESCE(br.starts_at, ps.starts_at) AS starts_at,
      COALESCE(br.ends_at, ps.ends_at) AS ends_at, COALESCE(br.timezone, ps.timezone) AS timezone, COALESCE(br.unit, 'slot') AS unit,
      ${variableContextSql}, c.organization_id, c.viewer_role, c.kind
    FROM authorized c LEFT JOIN ${BOOKING_RECORDS_SQL} br ON br.id = c.booking_id AND br.organization_id = c.organization_id
    LEFT JOIN product_sessions ps ON c.kind = 'session' AND ps.id = c.product_session_id AND ps.organization_id = c.organization_id
    ${variableJoinsSql('COALESCE(br.location_id, ps.location_id, c.location_id)')}`, params: access.params }
}

export type ConversationMessageVariablesRow = Omit<GuestMessageBooking, 'id'> & {
  id: string | null
  organization_id: string
  viewer_role: string
  kind: string
}

const bookingVariablesSql = `${BOOKING_RECORDS_SQL} br JOIN conversations c ON c.id = br.conversation_id AND c.organization_id = br.organization_id
      ${variableJoinsSql('br.location_id')}`

/** A scheduled message's booking, as the JSON of what its automatic message is filled from when it is sent; null without one. */
export function guestMessageBookingJsonSql(bookingId: string): string {
  return `(SELECT json_object(${Object.entries(bookingColumns).map(([key, column]) => `'${key}', ${column}`).join(', ')}) FROM ${bookingVariablesSql} WHERE br.id = ${bookingId})`
}

export async function readGuestMessageBooking(db: DbClient, organizationId: string, selection: BatchQuery) {
  const [bookings, sourceLocale] = await executeBatch(db, [{
    query: `SELECT ${Object.entries(bookingColumns).map(([key, column]) => `${column} AS ${key}`).join(', ')} FROM ${bookingVariablesSql}
      WHERE br.organization_id = ? AND ${selection.query}`,
    params: [organizationId, ...(selection.params ?? [])],
  }, sourceLocaleQuery(organizationId)], { operation: 'Read automatic message variables' })
  const booking = bookings!.results[0] as GuestMessageBooking | undefined
  return booking ? { booking, locale: booking.guest_locale ?? sourceLocaleFromRows(organizationId, sourceLocale!.results).locale } : null
}

function fillGuestMessage(body: string, guestName: string | null, booking: GuestMessageBooking | null, locale: string): { body: string } | { missing: string } {
  const variables = guestMessageVariables(body)
  const window = () => booking && bookedRecordWindow(booking)
  const date = (point: 'start' | 'end') => {
    const at = window()?.[point]
    return at ? formatCalendarDate(at.date, locale) : null
  }
  const time = (point: 'start' | 'end') => {
    const at = window()?.[point]
    return booking && at?.instant ? formatTimestamp(at.instant, locale, booking.timezone, { timeStyle: 'short' }) : null
  }
  const values: Record<Variable, () => string | null> = {
    guest_first_name: () => stayGuestFirstName(guestName),
    guest_name: () => guestName,
    address: () => booking ? formatPostalAddress(parsePostalAddress(booking.address)) : null,
    nights: () => {
      const dates = booking?.unit === 'nights' && window()
      return dates ? new Intl.NumberFormat(locale).format(calendarDayOffset(dates.start.date, dates.end.date)) : null
    },
    checkin_date: () => date('start'),
    checkin_time: () => time('start'),
    checkout_date: () => date('end'),
    checkout_time: () => time('end'),
    attorney_name: () => booking?.attorney_name ?? null,
    party_size: () => booking?.party_size == null ? null : new Intl.NumberFormat(locale).format(booking.party_size),
  }
  const replacements = variables.map(key => values[key]())
  const missing = replacements.findIndex(value => !value?.trim())
  if (missing !== -1) return { missing: Array.from(body.matchAll(tokenPattern))[missing]![0] }
  let index = 0
  return { body: body.replaceAll(tokenPattern, () => replacements[index++]!) }
}

export function renderGuestMessage(body: string, booking: GuestMessageBooking, locale: string): string {
  const result = fillGuestMessage(body, booking.guest_name, booking, locale)
  if ('missing' in result) messagingError(422, 'MESSAGE_VARIABLE_VALUE_REQUIRED', `The booking has no value for ${result.missing}`, 'body')
  return result.body
}

/** The text a guest would receive from this body and booking, as the send fills it; null when a value it needs is missing, which fails the send. */
export function previewGuestMessage(body: string, booking: Omit<GuestMessageBooking, 'id'> & { id: string | null }, sourceLocale: string) {
  const result = fillGuestMessage(body, booking.guest_name, booking.id === null ? null : { ...booking, id: booking.id }, booking.guest_locale ?? sourceLocale)
  return 'body' in result ? result.body : null
}

/**
 * A scheduled message as its guest receives it: an automatic message is filled from its booking (guestMessageBookingJsonSql) as the send fills it,
 * and a reply is sent as written. Null when the send could not fill it either.
 */
export function scheduledGuestMessageText(message: { body: string; template_id: string | null; booking: GuestMessageBooking | null }, sourceLocale: string): string | null {
  if (message.template_id === null || !hasGuestMessageVariables(message.body)) return message.body
  return message.booking === null ? null : previewGuestMessage(message.body, message.booking, sourceLocale)
}
