import { HTTPError } from 'nitro'
import { executeBatch, type BatchQuery, type DbClient } from '~/server/db'
import { sourceLocaleFromRows, sourceLocaleQuery } from '~/server/utils/localization'
import { stayGuestFirstName, stayGuestLastName } from '~/shared/bookings'
import { calendarDayOffset } from '~/shared/calendar-date'
import { RESERVATION_HOST_SQL } from '~/shared/member-scheduling'
import { negotiatePlatformLocale, platformText } from '~/shared/platform-locales'
import { stayHouseRuleLines, type ProductDetails } from '~/shared/product-details'
import { stayCheckInMethods, stayCheckoutTasks, type StayCheckInMethod, type StayCheckoutTask } from '~/shared/stay-listing'
import { formatPostalAddress, parsePostalAddress } from '~/utils/postal-address'
import { formatCalendarDate, formatTime, formatTimestamp } from '~/utils/timezone'
import { messagingError } from './guest-message-schedule'
import { readBookedRecordWindow, type BookedRecord } from './requests'

/** Every detail a message can carry, under the headings the editor lists them in. */
export const GUEST_MESSAGE_VARIABLE_GROUPS = {
  guest: ['guest_first_name', 'guest_last_name', 'guest_name'],
  trip: ['checkin_date', 'checkin_time', 'checkout_date', 'checkout_time', 'nights', 'party_size', 'confirmation_code', 'attorney_name'],
  listing: ['product_name', 'locality', 'address', 'wifi_network', 'wifi_password', 'bedrooms', 'beds', 'bathrooms', 'host_first_name', 'host_last_name', 'contact_phone',
    'directions', 'getting_around', 'neighborhood_description', 'check_in_method', 'checkout_instructions', 'house_rules', 'house_manual', 'guest_access', 'interaction_with_guests'],
} as const
export const GUEST_MESSAGE_VARIABLES = [...GUEST_MESSAGE_VARIABLE_GROUPS.guest, ...GUEST_MESSAGE_VARIABLE_GROUPS.trip, ...GUEST_MESSAGE_VARIABLE_GROUPS.listing]
export type GuestMessageVariable = typeof GUEST_MESSAGE_VARIABLES[number]
type Variable = GuestMessageVariable
/** Those every booking can fill; the rest are a home's, but for a consultation's attorney and a table's party. */
const EVERY_BOOKING: readonly Variable[] = ['guest_first_name', 'guest_last_name', 'guest_name', 'checkin_date', 'checkin_time', 'checkout_date', 'checkout_time', 'address']
/** A name can be one word or none: a message reads on without it, and the space before it goes too. */
const OPTIONAL: readonly Variable[] = ['guest_first_name', 'guest_last_name', 'guest_name', 'host_last_name']
/** What a home itself holds: the page its host sets each on, under the listing or, for its location's phone, the location. */
const HOME_VARIABLES: Partial<Record<Variable, string>> = {
  checkin_time: 'arrival-time', checkout_time: 'arrival-time', address: 'location', locality: 'location', contact_phone: 'contact', wifi_network: 'wifi', wifi_password: 'wifi',
  bedrooms: 'rooms', beds: 'rooms', bathrooms: 'rooms', host_first_name: 'team', directions: 'directions', getting_around: 'location/getting_around', neighborhood_description: 'location/neighborhood_description',
  check_in_method: 'check-in-method/method', checkout_instructions: 'checkout-instructions', house_rules: 'house-rules', house_manual: 'house-manual',
  guest_access: 'description/guest_access', interaction_with_guests: 'description/interaction_with_guests',
}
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

const contactPhoneSql = (location: string) => `CASE WHEN ${location}.status = 'active' THEN ${location}.phone END`

/** What a message's variables are read from, by the aliases of its booking, location, attorney and conversation. */
const variableColumns = (at: { booking: string; location: string; attorney: string; conversation: string }) => ({
  address: `${at.location}.address`, party_size: `${at.booking}.party_size`, attorney_name: `${at.attorney}.name`,
  guest_name: `json_extract(${at.conversation}.payload_json, '$.guest.name')`, guest_locale: `json_extract(${at.conversation}.payload_json, '$.guest.locale')`,
  contact_phone: contactPhoneSql(at.location),
  // The code the guest's own reservation shows.
  confirmation_code: `COALESCE(${at.booking}.channel_booking_id, upper(substr(${at.booking}.id, 1, 8)))`,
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

type HomeRead = Pick<GuestMessageBooking, 'address' | 'contact_phone' | 'home_json'>
/** What a message says of its home and location, for a booking there or for the home alone. */
function homeValues(at: HomeRead | null, locale: string) {
  const home = at?.home_json ? JSON.parse(at.home_json) as GuestMessageHome : null
  const details = home ? JSON.parse(home.details_json) as ProductDetails : {}
  const detail = (key: keyof ProductDetails) => typeof details[key] === 'string' ? details[key] : null
  const number = (value: number | null | undefined) => value == null ? null : new Intl.NumberFormat(locale).format(value)
  const words = () => negotiatePlatformLocale(locale)
  const address = () => at ? parsePostalAddress(at.address) : null
  return {
    address: () => formatPostalAddress(address()),
    locality: () => address()?.locality ?? null,
    contact_phone: () => at?.contact_phone ?? null,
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
  } satisfies Partial<Record<Variable, () => string | null>>
}

export type MessageHomeRow = HomeRead & { id: string; name: string; organization_slug: string; location_slug: string | null; check_in_time: string | null; check_out_time: string | null }
/** The homes a message can be for, each with the details it holds; those of `productIds` alone when given. */
export function messageHomesQuery(organization: string | { sql: string }, productIds?: readonly string[]): BatchQuery {
  return { query: `SELECT listed.product_id AS id, COALESCE(listed.internal_name, listed_product.name) AS name, o.slug AS organization_slug, l.slug AS location_slug, times.check_in_time, times.check_out_time,
      l.address, ${contactPhoneSql('l')} AS contact_phone, ${homeSql('listed')} AS home_json
    FROM product_stay_configs listed JOIN products listed_product ON listed_product.id = listed.product_id AND listed_product.organization_id = listed.organization_id
    JOIN product_booking_configs times ON times.product_id = listed.product_id AND times.organization_id = listed.organization_id
    JOIN organization o ON o.id = listed.organization_id
    LEFT JOIN business_locations l ON l.id = listed.location_id AND l.organization_id = listed.organization_id
    WHERE listed.organization_id = ${typeof organization === 'string' ? '?' : organization.sql}${productIds ? ' AND listed.product_id IN (SELECT value FROM json_each(?))' : ''} ORDER BY name, listed.product_id`,
  params: [...typeof organization === 'string' ? [organization] : [], ...productIds ? [JSON.stringify(productIds)] : []] }
}

/** Which of `keys` each home has no value for: a message with one could not be sent to its guests. */
export function unsetHomeVariables(keys: readonly Variable[], homes: readonly MessageHomeRow[]): { key: Variable; homes: MessageHomeRow[] }[] {
  const asked = keys.filter(key => HOME_VARIABLES[key] !== undefined)
  if (!asked.length) return []
  const read = homes.map(home => ({ home, values: { ...homeValues(home, 'en'), checkin_time: () => home.check_in_time, checkout_time: () => home.check_out_time } as Partial<Record<Variable, () => string | null>> }))
  return asked.map(key => ({ key, homes: read.filter(({ values }) => !values[key]!()?.trim()).map(({ home }) => home) })).filter(entry => entry.homes.length)
}

/** Refuses a scheduled message that some of its homes could not fill, with a link to each home's own page for what it lacks. */
export function requireHomeVariables(keys: readonly Variable[], homes: readonly MessageHomeRow[], locale: string): void {
  const unset = unsetHomeVariables(keys, homes)
  if (!unset.length) return
  const names = new Intl.ListFormat(locale, { type: 'conjunction' })
  const label = (key: Variable) => guestMessageVariableLabel('lodging', key, locale)
  throw new HTTPError({ statusCode: 422, message: unset.map(({ key, homes: lacking }) => platformText(locale, 'cms.message_details_unset', { detail: label(key), homes: names.format(lacking.map(home => home.name)) })).join(' '),
    data: { code: 'MESSAGE_DETAILS_UNSET', field: 'body', links: unset.flatMap(({ key, homes: lacking }) => lacking.map((home) => {
      const base = `/dashboard/${encodeURIComponent(home.organization_slug)}`
      return { label: `${label(key)} · ${home.name}`, to: key === 'contact_phone' ? `${base}/locations/${encodeURIComponent(home.location_slug!)}/${HOME_VARIABLES[key]}` : `${base}/products/${encodeURIComponent(home.id)}/${HOME_VARIABLES[key]}` }
    })) } })
}

type HomeFacts = { stay: Record<string, unknown>; details: ProductDetails }
const HOME_COLUMNS: Partial<Record<Variable, string>> = { checkin_time: 'check_in_time', checkout_time: 'check_out_time', host_first_name: 'assigned_member_id' }
/** The details a home held and a save takes from it. */
function clearedHomeVariables(before: HomeFacts, after: HomeFacts): Variable[] {
  const held = ({ stay, details }: HomeFacts, key: Variable) => {
    if (key === 'house_rules') return stayHouseRuleLines(details, value => value).length > 0
    const value = stay[HOME_COLUMNS[key] ?? key] ?? details[key as keyof ProductDetails]
    return Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null && String(value).trim() !== '' && value !== '[]'
  }
  return (Object.keys(HOME_VARIABLES) as Variable[]).filter(key => held(before, key) && !held(after, key))
}

/** The scheduled messages for one home that carry a detail. */
export const homeMessagesQuery = (organizationId: string, productId: string): BatchQuery => ({ query: `SELECT t.id, t.title, t.body, o.slug AS organization_slug FROM message_templates t JOIN organization o ON o.id = t.organization_id
    WHERE t.organization_id = ? AND t.schedule_json IS NOT NULL AND instr(t.body, '{{') > 0 AND EXISTS (SELECT 1 FROM json_each(t.schedule_json, '$.product_ids') WHERE value = ?) ORDER BY t.title, t.id`, params: [organizationId, productId] })
export type HomeMessageRow = { id: string; title: string; body: string; organization_slug: string }

/** Refuses to empty a detail a scheduled message sends, naming the message. */
export function requireUnusedHomeVariables(before: HomeFacts, after: HomeFacts, messages: readonly HomeMessageRow[], locale: string): void {
  if (!messages.length) return
  const cleared = clearedHomeVariables(before, after)
  const used = messages.flatMap(message => guestMessageVariables(message.body).filter(key => cleared.includes(key)).map(key => ({ message, key })))
  if (!used.length) return
  throw new HTTPError({ statusCode: 422, message: used.map(({ message, key }) => platformText(locale, 'cms.message_detail_in_use', { title: message.title, detail: guestMessageVariableLabel('lodging', key, locale) })).join(' '),
    data: { code: 'MESSAGE_DETAIL_IN_USE', field: used[0]!.key, links: [...new Map(used.map(({ message }) => [message.id, { label: message.title, to: `/dashboard/${encodeURIComponent(message.organization_slug)}/messages/settings/quick-replies/${encodeURIComponent(message.id)}` }])).values()] } })
}

/** Each detail's name to this business, as Airbnb names it to a host. */
export function guestMessageVariableLabel(vertical: string | null, key: GuestMessageVariable, locale: string): string {
  const lodging = vertical === 'lodging'
  const legal = vertical === 'service'
  const restaurant = vertical === 'restaurant'
  const agency = vertical === 'agency'
  return platformText(locale, ({
    guest_first_name: legal ? 'cms.message_client_first_name' : restaurant ? 'cms.message_party_first_name' : agency ? 'cms.first_name' : 'cms.guest_first_name',
    guest_last_name: legal ? 'cms.message_client_last_name' : restaurant ? 'cms.message_party_last_name' : agency ? 'cms.last_name' : 'cms.guest_last_name',
    guest_name: legal ? 'cms.message_client_name' : restaurant ? 'cms.message_party_name' : agency ? 'cms.full_name' : 'cms.guest_full_name',
    checkin_date: lodging ? 'cms.automatic_arrival_date' : legal ? 'cms.message_consultation_date' : 'cms.message_booking_date',
    checkin_time: lodging ? 'cms.automatic_arrival_time' : legal ? 'cms.message_consultation_time' : 'cms.message_booking_time',
    checkout_date: lodging ? 'cms.automatic_departure_date' : legal ? 'cms.message_consultation_end_date' : 'cms.message_booking_end_date',
    checkout_time: lodging ? 'cms.automatic_departure_time' : legal ? 'cms.message_consultation_end_time' : 'cms.message_booking_end_time',
    nights: 'cms.message_nights', party_size: lodging ? 'cms.number_of_guests' : 'cms.party_size', confirmation_code: 'cms.confirmation_code',
    attorney_name: 'cms.message_attorney_name', product_name: 'cms.home_name', locality: 'cms.location_city', address: 'cms.address', wifi_network: 'cms.wifi_network', wifi_password: 'cms.wifi_password',
    bedrooms: 'cms.bedrooms', beds: 'cms.beds', bathrooms: 'cms.bathrooms', host_first_name: 'cms.host_first_name', host_last_name: 'cms.host_last_name', contact_phone: 'cms.host_phone_number',
    directions: 'cms.directions', getting_around: 'stay.getting_around', neighborhood_description: 'stay.neighborhood_description', check_in_method: 'cms.check_in_method',
    checkout_instructions: 'cms.checkout_instructions', house_rules: 'cms.house_rules', house_manual: 'cms.house_manual',
    guest_access: 'cms_metadata.registry.guest_access_a96229', interaction_with_guests: 'cms_metadata.registry.interaction_with_guests_d20960',
  } satisfies Record<GuestMessageVariable, string>)[key])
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
  const number = (value: number | null | undefined) => value == null ? null : new Intl.NumberFormat(locale).format(value)
  const values: Record<Variable, () => string | null> = {
    ...homeValues(booking, locale),
    guest_first_name: () => stayGuestFirstName(guestName),
    guest_last_name: () => stayGuestLastName(guestName),
    guest_name: () => guestName,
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
  }
  const replacements: (string | null)[] = []
  for (const [, name] of tokens) {
    replacements.push(values[name!.trim() as Variable]())
    if (unreadable) return { failure: unreadable }
  }
  const optional = (index: number) => OPTIONAL.includes(tokens[index]![1]!.trim() as Variable)
  const missing = replacements.findIndex((value, index) => !value?.trim() && !optional(index))
  if (missing !== -1) return { failure: { statusCode: 422, code: 'MESSAGE_VARIABLE_VALUE_REQUIRED', message: `The booking has no value for ${tokens[missing]![0]}`, field: 'body' } }
  // An absent name leaves no trace: brackets that held only it go too, and one opening a line or a clause takes the comma after it. Elsewhere that comma is the sentence's.
  let filled = '', from = 0
  for (const [index, token] of tokens.entries()) {
    filled += body.slice(from, token.index)
    from = token.index + token[0].length
    const value = replacements[index]
    if (value?.trim()) { filled += value; continue }
    const closing = /^[^\S\n]*\)/.exec(body.slice(from))
    if (closing && /\([^\S\n]*$/.test(filled)) {
      filled = filled.replace(/\([^\S\n]*$/, '')
      from += closing[0].length
    }
    const opens = /(?:^|[\n.!?:;,(])[^\S\n]*$/.test(filled), closes = /^(?:[.!?:;)\n]|$)/.test(body.slice(from))
    if (opens && !closes) from += /^,? ?/.exec(body.slice(from))![0].length
    else filled = filled.replace(/,? ?$/, '')
  }
  filled += body.slice(from)
  // A message of nothing but names its guest has not given has no text to send.
  return filled.trim() ? { body: filled } : { failure: { statusCode: 422, code: 'MESSAGE_VARIABLE_VALUE_REQUIRED', message: `The booking has no value for ${tokens[0]![0]}`, field: 'body' } }
}

export function renderGuestMessage(body: string, booking: GuestMessageBooking, locale: string): string {
  const result = fillGuestMessage(body, booking.guest_name, booking, locale)
  if ('failure' in result) messagingError(result.failure.statusCode, result.failure.code, result.failure.message, result.failure.field)
  return result.body
}

/** A social conversation can supply a name, without booking or listing details. */
export function renderSocialReply(body: string, name: string | null): string {
  const result = fillGuestMessage(body, name, null, 'en')
  if ('failure' in result) messagingError(result.failure.statusCode, result.failure.code, result.failure.message, result.failure.field)
  return result.body
}

/** The text a guest would receive from this body and booking, as the send fills it; null when the send could not fill it either. */
export function previewGuestMessage(body: string, booking: Omit<GuestMessageBooking, 'id'> & { id: string | null }, sourceLocale: string) {
  const result = fillGuestMessage(body, booking.guest_name, booking.id === null ? null : { ...booking, id: booking.id }, booking.guest_locale ?? sourceLocale)
  return 'body' in result ? result.body : null
}

/**
 * A scheduled message as its guest receives it: a sent one as it was delivered;
 * otherwise an automatic message filled from its booking (guestMessageBookingJsonSql) as the send fills it, and a reply as written.
 * Null when there is no text to show.
 */
export function scheduledGuestMessageText(message: { body: string; author_user_id: string | null; status: string; booking: GuestMessageBooking | null; sent_body: string | null }, sourceLocale: string): string | null {
  if (message.status === 'sent') return message.sent_body
  if (message.author_user_id !== null || !hasGuestMessageVariables(message.body)) return message.body
  return message.booking === null ? null : previewGuestMessage(message.body, message.booking, sourceLocale)
}
