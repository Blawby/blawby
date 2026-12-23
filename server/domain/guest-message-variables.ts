import { executeBatch, type BatchQuery, type DbClient } from '~/server/db'
import { sourceLocaleFromRows, sourceLocaleQuery } from '~/server/utils/localization'
import { stayGuestFirstName, stayGuestLastName } from '~/shared/bookings'
import { calendarDayOffset } from '~/shared/calendar-date'
import { isCurrencyCode } from '~/shared/currencies'
import { RESERVATION_HOST_SQL } from '~/shared/member-scheduling'
import { negotiatePlatformLocale } from '~/shared/platform-locales'
import { formatMinorAmount } from '~/shared/prices'
import { stayHouseRuleLines, type ProductDetails } from '~/shared/product-details'
import { stayCheckInMethods, stayCheckoutTasks, type StayCheckInMethod, type StayCheckoutTask } from '~/shared/stay-listing'
import { formatPostalAddress, parsePostalAddress } from '~/utils/postal-address'
import { formatCalendarDate, formatTime, formatTimestamp } from '~/utils/timezone'
import { isScheduledFailureCode, messagingError, scheduledFailureCause } from './guest-message-schedule'
import { readBookedRecordWindow, type BookedRecord } from './requests'

/** Every detail a message can carry, under the headings the editor lists them in. */
export const GUEST_MESSAGE_VARIABLE_GROUPS = {
  guest: ['guest_first_name', 'guest_last_name', 'guest_name'],
  trip: ['checkin_date', 'checkin_time', 'checkout_date', 'checkout_time', 'nights', 'party_size', 'confirmation_code', 'total_price', 'attorney_name'],
  listing: ['product_name', 'locality', 'address', 'wifi_network', 'wifi_password', 'bedrooms', 'beds', 'bathrooms', 'host_first_name', 'host_last_name', 'contact_phone',
    'directions', 'getting_around', 'neighborhood_description', 'check_in_method', 'checkout_instructions', 'house_rules', 'house_manual', 'guest_access', 'interaction_with_guests'],
} as const
export const GUEST_MESSAGE_VARIABLES = [...GUEST_MESSAGE_VARIABLE_GROUPS.guest, ...GUEST_MESSAGE_VARIABLE_GROUPS.trip, ...GUEST_MESSAGE_VARIABLE_GROUPS.listing]
export type GuestMessageVariable = typeof GUEST_MESSAGE_VARIABLES[number]
type Variable = GuestMessageVariable
/** Those every booking can fill; the rest are a home's, but for a consultation's attorney and a table's party. */
const EVERY_BOOKING: readonly Variable[] = ['guest_first_name', 'guest_last_name', 'guest_name', 'checkin_date', 'checkin_time', 'checkout_date', 'checkout_time', 'address']
/** Whether a business of this vertical is offered the detail. */
export function offersGuestMessageVariable(vertical: string | null, key: Variable): boolean {
  if (vertical === 'agency') return (GUEST_MESSAGE_VARIABLE_GROUPS.guest as readonly Variable[]).includes(key)
  if (key === 'attorney_name') return vertical === 'service'
  return EVERY_BOOKING.includes(key) || vertical === 'lodging' || key === 'party_size' && vertical === 'restaurant'
}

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
  contact_phone?: string | null
  confirmation_code?: string | null
  total_minor?: number | null
  currency?: string | null
  /** A stay's home (GuestMessageHome) as JSON; null for any other booking. */
  home_json?: string | null
}
interface GuestMessageHome {
  product_name: string
  host_name: string | null
  bedrooms: number | null
  beds: number | null
  bathrooms: number | null
  check_in_method: StayCheckInMethod | null
  wifi_network: string | null
  wifi_password: string | null
  directions: string | null
  house_manual: string | null
  checkout_instructions: string
  details_json: string
}
/** The home a booking is a stay at, by its own key. D1 takes 32 arguments to a function, so the home is one value of the booking's; `|| ''` keeps it text inside another JSON object. */
const homeSql = (booking: string) => `(SELECT json_object('product_name', home_product.name, 'host_name', json_extract(${RESERVATION_HOST_SQL}, '$.name'), 'bedrooms', home.bedrooms, 'beds', home.beds, 'bathrooms', home.bathrooms,
        'check_in_method', home.check_in_method, 'wifi_network', home.wifi_network, 'wifi_password', home.wifi_password, 'directions', home.directions, 'house_manual', home.house_manual,
        'checkout_instructions', home.checkout_instructions, 'details_json', home_product.details_json) || ''
      FROM product_stay_configs home JOIN products home_product ON home_product.id = home.product_id AND home_product.organization_id = home.organization_id
      JOIN product_booking_configs home_config ON home_config.product_id = home.product_id AND home_config.organization_id = home.organization_id
      LEFT JOIN member m ON m.id = home_config.assigned_member_id AND m.organizationId = home.organization_id
      LEFT JOIN user u ON u.id = m.userId
      LEFT JOIN member_scheduling ms ON ms.member_id = home_config.assigned_member_id AND ms.organization_id = home.organization_id
      WHERE home.product_id = ${booking}.product_id AND home.organization_id = ${booking}.organization_id)`

/** What a message's variables are read from, by the aliases of its booking, location, attorney and conversation. */
const variableColumns = (at: { booking: string; location: string; attorney: string; conversation: string }) => ({
  address: `${at.location}.address`, party_size: `${at.booking}.party_size`, attorney_name: `${at.attorney}.name`,
  guest_name: `json_extract(${at.conversation}.payload_json, '$.guest.name')`, guest_locale: `json_extract(${at.conversation}.payload_json, '$.guest.locale')`,
  contact_phone: `CASE WHEN ${at.location}.status = 'active' THEN ${at.location}.phone END`,
  // The code the guest's own reservation shows.
  confirmation_code: `COALESCE(${at.booking}.channel_booking_id, upper(substr(${at.booking}.id, 1, 8)))`,
  // A channel's amount can be what it pays the host, which is not the guest's price.
  total_minor: `CASE WHEN ${at.booking}.owner = 'app' THEN ${at.booking}.total_minor END`, currency: `${at.booking}.currency`,
  home_json: homeSql(at.booking),
})
const selectList = (columns: Record<string, string>) => Object.entries(columns).map(([key, column]) => `${column} AS ${key}`).join(', ')
/** A booking's nights or its session slot, as BOOKING_RECORDS_SQL reads its unit. */
const unitSql = (booking: string) => `CASE WHEN ${booking}.product_session_id IS NULL THEN 'nights' ELSE 'slot' END`
/** The attorney assigned to a service booking's offering, as `attorney`. */
const attorneyJoinsSql = (booking: string, attorney: string) => `LEFT JOIN product_booking_configs ${attorney}_config ON ${attorney}_config.product_id = ${booking}.product_id AND ${attorney}_config.organization_id = ${booking}.organization_id
      LEFT JOIN products ${attorney}_product ON ${attorney}_product.id = ${booking}.product_id AND ${attorney}_product.organization_id = ${booking}.organization_id
      LEFT JOIN member ${attorney}_member ON ${attorney}_member.id = ${attorney}_config.assigned_member_id AND ${attorney}_member.organizationId = ${booking}.organization_id AND ${attorney}_product.kind = 'service'
      LEFT JOIN user ${attorney} ON ${attorney}.id = ${attorney}_member.userId`
/** A bookings row's message variables: its columns, and the joins they read, each alias named after the booking's. */
const bookingVariables = (booking: string) => ({
  columns: { id: `${booking}.id`, starts_at: `${booking}.starts_at`, ends_at: `${booking}.ends_at`, timezone: `${booking}.timezone`, unit: unitSql(booking),
    ...variableColumns({ booking, location: `${booking}_location`, attorney: `${booking}_attorney`, conversation: `${booking}_conversation` }) },
  joins: `LEFT JOIN conversations ${booking}_conversation ON ${booking}_conversation.organization_id = ${booking}.organization_id AND ${booking}_conversation.booking_id = ${booking}.id AND ${booking}_conversation.kind = 'booking'
      LEFT JOIN business_locations ${booking}_location ON ${booking}_location.id = ${booking}.location_id AND ${booking}_location.organization_id = ${booking}.organization_id
      ${attorneyJoinsSql(booking, `${booking}_attorney`)}`,
})

/** The joins guestMessageBookingJsonSql reads, for a bookings row joined as `booking`. */
export function guestMessageBookingJoinsSql(booking: string): string {
  return bookingVariables(booking).joins
}

/** A scheduled message's booking, joined as `booking` with guestMessageBookingJoinsSql, as the JSON of what the send fills its message from; null without one. */
export function guestMessageBookingJsonSql(booking: string): string {
  return `CASE WHEN ${booking}.id IS NULL THEN NULL ELSE json_object(${Object.entries(bookingVariables(booking).columns).map(([key, column]) => `'${key}', ${column}`).join(', ')}) END`
}

export function conversationMessageVariablesQuery(access: BatchQuery): BatchQuery {
  return { query: `WITH authorized AS MATERIALIZED (${access.query})
    SELECT COALESCE(br.id, ps.id) AS id, COALESCE(br.starts_at, ps.starts_at) AS starts_at,
      COALESCE(br.ends_at, ps.ends_at) AS ends_at, COALESCE(br.timezone, ps.timezone) AS timezone, CASE WHEN br.id IS NULL THEN 'slot' ELSE ${unitSql('br')} END AS unit,
      ${selectList(variableColumns({ booking: 'br', location: 'l', attorney: 'attorney', conversation: 'c' }))}, c.organization_id, c.viewer_role, c.kind
    FROM authorized c LEFT JOIN bookings br ON br.id = c.booking_id AND br.organization_id = c.organization_id
    LEFT JOIN product_sessions ps ON c.kind = 'session' AND ps.id = c.product_session_id AND ps.organization_id = c.organization_id
    LEFT JOIN business_locations l ON l.id = COALESCE(br.location_id, ps.location_id, c.location_id) AND l.organization_id = c.organization_id
    ${attorneyJoinsSql('br', 'attorney')}`, params: access.params }
}

export type ConversationMessageVariablesRow = Omit<GuestMessageBooking, 'id'> & {
  id: string | null
  organization_id: string
  viewer_role: string
  kind: string
}

export async function readGuestMessageBooking(db: DbClient, organizationId: string, selection: BatchQuery) {
  const [bookings, sourceLocale] = await executeBatch(db, [{
    // A booking without its guest conversation has no one to fill a message for.
    query: `SELECT ${selectList(bookingVariables('br').columns)} FROM bookings br ${bookingVariables('br').joins}
      WHERE br.organization_id = ? AND br_conversation.id IS NOT NULL AND ${selection.query}`,
    params: [organizationId, ...(selection.params ?? [])],
  }, sourceLocaleQuery(organizationId)], { operation: 'Read automatic message variables' })
  const booking = bookings!.results[0] as GuestMessageBooking | undefined
  return booking ? { booking, locale: booking.guest_locale ?? sourceLocaleFromRows(organizationId, sourceLocale!.results).locale } : null
}

type FillFailure = { statusCode: number; code: string; message: string; field: string }

/** The body filled from its booking, or the failure the send raises for it: an unknown variable, a booking window it cannot read, or a value it has none for. */
function fillGuestMessage(body: string, guestName: string | null, booking: GuestMessageBooking | null, locale: string): { body: string } | { failure: FillFailure } {
  const tokens = Array.from(body.matchAll(tokenPattern))
  const unknown = tokens.find(([, name]) => !GUEST_MESSAGE_VARIABLES.includes(name!.trim() as Variable))
  if (unknown) return { failure: { statusCode: 422, code: 'UNKNOWN_MESSAGE_VARIABLE', message: `Unknown message variable ${unknown[0]}`, field: 'body' } }
  const read = booking && readBookedRecordWindow(booking)
  let unreadable: FillFailure | null = null
  const window = () => {
    if (read && 'failure' in read) { unreadable ??= read.failure; return null }
    return read?.window ?? null
  }
  const date = (point: 'start' | 'end') => {
    const at = window()?.[point]
    return at ? formatCalendarDate(at.date, locale) : null
  }
  const time = (point: 'start' | 'end') => {
    const at = window()?.[point]
    return booking && at?.instant ? formatTimestamp(at.instant, locale, booking.timezone, { timeStyle: 'short' }) : null
  }
  const home = booking?.home_json ? JSON.parse(booking.home_json) as GuestMessageHome : null
  const details = home ? JSON.parse(home.details_json) as ProductDetails : {}
  const detail = (key: keyof ProductDetails) => typeof details[key] === 'string' ? details[key] : null
  const number = (value: number | null | undefined) => value == null ? null : new Intl.NumberFormat(locale).format(value)
  const words = () => negotiatePlatformLocale(locale)
  const address = () => booking ? parsePostalAddress(booking.address) : null
  const values: Record<Variable, () => string | null> = {
    guest_first_name: () => stayGuestFirstName(guestName),
    guest_last_name: () => stayGuestLastName(guestName),
    guest_name: () => guestName,
    address: () => formatPostalAddress(address()),
    locality: () => address()?.locality ?? null,
    nights: () => {
      const dates = booking?.unit === 'nights' && window()
      return dates ? number(calendarDayOffset(dates.start.date, dates.end.date)) : null
    },
    checkin_date: () => date('start'),
    checkin_time: () => time('start'),
    checkout_date: () => date('end'),
    checkout_time: () => time('end'),
    attorney_name: () => booking?.attorney_name ?? null,
    party_size: () => number(booking?.party_size),
    confirmation_code: () => booking?.confirmation_code ?? null,
    total_price: () => booking?.total_minor != null && isCurrencyCode(booking.currency) ? formatMinorAmount(booking.total_minor, booking.currency, locale) : null,
    contact_phone: () => booking?.contact_phone ?? null,
    product_name: () => home?.product_name ?? null,
    host_first_name: () => stayGuestFirstName(home?.host_name ?? null),
    host_last_name: () => stayGuestLastName(home?.host_name ?? null),
    bedrooms: () => number(home?.bedrooms),
    beds: () => number(home?.beds),
    bathrooms: () => number(home?.bathrooms),
    wifi_network: () => home?.wifi_network ?? null,
    wifi_password: () => home?.wifi_password ?? null,
    directions: () => home?.directions ?? null,
    house_manual: () => home?.house_manual ?? null,
    check_in_method: () => home?.check_in_method ? stayCheckInMethods(words())[home.check_in_method].label : null,
    checkout_instructions: () => home ? (JSON.parse(home.checkout_instructions) as { task: StayCheckoutTask; details: string | null }[])
      .map(step => stayCheckoutTasks(words())[step.task].label + (step.details ? `: ${step.details}` : '')).join('\n') : null,
    house_rules: () => stayHouseRuleLines(details, value => formatTime(value, locale), words()).join('\n'),
    getting_around: () => detail('getting_around'),
    neighborhood_description: () => detail('neighborhood_description'),
    guest_access: () => detail('guest_access'),
    interaction_with_guests: () => detail('interaction_with_guests'),
  }
  const replacements: (string | null)[] = []
  for (const [, name] of tokens) {
    replacements.push(values[name!.trim() as Variable]())
    if (unreadable) return { failure: unreadable }
  }
  const missing = replacements.findIndex(value => !value?.trim())
  if (missing !== -1) return { failure: { statusCode: 422, code: 'MESSAGE_VARIABLE_VALUE_REQUIRED', message: `The booking has no value for ${tokens[missing]![0]}`, field: 'body' } }
  let index = 0
  return { body: body.replaceAll(tokenPattern, () => replacements[index++]!) }
}

export function renderGuestMessage(body: string, booking: GuestMessageBooking, locale: string): string {
  const result = fillGuestMessage(body, booking.guest_name, booking, locale)
  if ('failure' in result) messagingError(result.failure.statusCode, result.failure.code, result.failure.message, result.failure.field)
  return result.body
}

/** The text a guest would receive from this body and booking, as the send fills it; null when the send could not fill it either. */
export function previewGuestMessage(body: string, booking: Omit<GuestMessageBooking, 'id'> & { id: string | null }, sourceLocale: string) {
  const result = fillGuestMessage(body, booking.guest_name, booking.id === null ? null : { ...booking, id: booking.id }, booking.guest_locale ?? sourceLocale)
  return 'body' in result ? result.body : null
}

/**
 * A scheduled message as its guest receives it: a sent one as it was delivered; one whose fill failed, none, as its reason says;
 * otherwise an automatic message filled from its booking (guestMessageBookingJsonSql) as the send fills it, and a reply as written.
 * Null when there is no text to show.
 */
export function scheduledGuestMessageText(message: { body: string; template_id: string | null; status: string; error_code: string | null; booking: GuestMessageBooking | null; sent_body: string | null }, sourceLocale: string): string | null {
  if (message.status === 'sent') return message.sent_body
  if (message.status === 'failed' && isScheduledFailureCode(message.error_code) && scheduledFailureCause(message.error_code) === 'plan') return null
  if (message.template_id === null || !hasGuestMessageVariables(message.body)) return message.body
  return message.booking === null ? null : previewGuestMessage(message.body, message.booking, sourceLocale)
}
