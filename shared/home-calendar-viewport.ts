import { z } from 'zod/mini'
import './zod'
import { STAY_CHANNELS } from './stay-channels.ts'
import { addLocalDays, isValidCalendarDate } from './calendar-date.ts'
import { localDateAt } from '../utils/timezone.ts'
import { calendarPresentationSchema } from './dashboard-presentation-contract.ts'
import { calendarCapabilitiesSchema } from './calendar-capabilities.ts'

export const calendarDate = z.string().check(z.refine(isValidCalendarDate))
const path = z.string().check(z.regex(/^\/(?!\/)/))
const positive = z.int().check(z.positive())
const amount = z.int().check(z.nonnegative())
const calendarWindow = z.object({ from: calendarDate, to: calendarDate })

const calendarOperation = z.object({
  endpoint: path, anchor: calendarDate, max_days: positive,
})

export const homeCalendarViewportSchema = z.object({
  organization_id: z.string().check(z.minLength(1)),
  timezone: z.string().check(z.minLength(1)),
  locale: z.string().check(z.minLength(1)),
  /** The date the header marks as today: one home's own, the reader's when the server knows their zone, else the business's. */
  today: calendarDate,
  today_by_timezone: z.record(z.string(), calendarDate),
  search: z.optional(z.string()),
  booking_search: z.object({
    endpoint: path, label: z.string(), results_label: z.string(), loading_label: z.string(),
    empty_label: z.string(), empty_image: z.optional(z.string()), error_label: z.string(), more_label: z.string(),
  }),
  airbnb_setup: z.optional(z.object({ to: path, label: z.string() })),
  viewport: calendarOperation,
  presentation: calendarPresentationSchema,
  settings_to: z.optional(path),
  add_stay_to: z.optional(path),
  labels: z.object({
    previous: z.string(), next: z.string(), today: z.string(), retry: z.string(), available: z.string(), unavailable: z.optional(z.string()),
    blocked: z.string(), held: z.string(), overbooked: z.optional(z.string()),
    /** What a bar's colour says of its payment; `paid_through` names a lease's last billed night in "{value_1}". */
    payment_states: z.object({ unknown: z.string(), paid: z.string(), paid_through: z.string(), upcoming: z.string(), overdue: z.string() }),
    edit_selection: z.string(), select_nights_by_dates: z.optional(z.string()), cancel: z.string(), loading: z.string(),
    load_error: z.string(), empty: z.string(), no_price: z.string(), select_nights: z.string(),
    search_homes: z.string(), add_stay: z.string(), close: z.string(), minimum_nights: z.string(),
    month: z.string(), previous_year: z.string(), next_year: z.string(),
    /** The released iOS 1.9.6 (74) dashboard's document requires both; its menu names its views with them. */
    view: z.string(), places: z.string(),
    /** The empty grid's picture. */
    empty_image: z.optional(z.string()),
    /** A selection's words: "{value_1} selected" homes, its length in days, and why a member who cannot edit nights sees Edit disabled. */
    selected: z.optional(z.string()), one_night: z.optional(z.string()), nights: z.optional(z.string()), cannot_edit: z.optional(z.string()),
    /** What a search of the homes says when none match. */
    no_match: z.optional(z.string()), change_minimum_nights: z.optional(z.string()),
  }),
})

export const homeCalendarBookingSearchSchema = z.object({
  bookings: z.array(z.object({
    booking_id: z.string().check(z.minLength(1)), product_id: z.string().check(z.minLength(1)), unit: z.enum(['nights', 'slot']), guest_name: z.nullable(z.string()),
    product_name: z.string(), status: z.string(), status_label: z.nullable(z.string()), day: calendarDate,
    /** Absent where the viewer may open neither the reservation nor its conversation. */
    to: z.optional(path),
    /** A stay's checkout day: its card names the nights from `day` to this one. */
    end_day: z.optional(calendarDate),
    /** What was booked's own picture, the home of a stay; null where it has none. */
    image_url: z.optional(z.nullable(z.string())),
  })),
  pagination: z.object({ next_offset: z.nullable(amount) }),
})

const calendarHome = z.object({
  product_id: z.string().check(z.minLength(1)), name: z.string(), internal_name: z.string(), timezone: z.string().check(z.minLength(1)),
  currency: z.string().check(z.regex(/^[A-Z]{3}$/)), base_price_minor: z.nullable(amount),
  /** Absent for a cleaner, who reads no booking rules. */
  min_nights: z.optional(positive),
  address: z.nullable(z.object({ address: z.string(), city: z.nullable(z.string()) })),
  photos: z.array(z.object({ url: z.string(), alt_text: z.nullable(z.string()) })),
})

const calendarNight = z.object({
  sibling_closure: z.optional(z.nullable(z.object({ product_id: z.nullable(z.string()), internal_name: z.nullable(z.string()), booking_id: z.nullable(z.string()), code: z.enum(['booked', 'blocked']), reason: z.optional(z.string()) }))),
  date: calendarDate, available: z.boolean(), booking_id: z.nullable(z.string()), closed: z.boolean(),
  price_minor: z.nullable(amount), min_stay_arrival: z.optional(positive), max_stay: z.nullable(positive),
  closed_to_arrival: z.boolean(), closed_to_departure: z.boolean(), source: z.nullable(z.enum(['host', 'import'])),
  channel: z.nullable(z.object({ state: z.enum(['pending', 'pushed', 'needs_review']), detail: z.nullable(z.string()) })),
  minimum_gap: z.optional(z.object({ from: calendarDate, to: calendarDate, detail: z.string() })),
})

const nightEditor = z.object({
  to: path, path, method: z.literal('PUT'), readback: path, can_edit_price: z.boolean(),
})

const calendarStay = z.object({
  unit: z.literal('nights'), booking_id: z.string().check(z.minLength(1)), product_id: z.string().check(z.minLength(1)),
  label: z.string(), accessibility_label: z.string(), status: z.string(), guest_name: z.nullable(z.string()), adults: amount, children: amount,
  check_in_date: calendarDate, check_out_date: calendarDate,
  conversation_id: z.optional(z.nullable(z.string())), total_minor: z.optional(amount), paid_minor: z.optional(z.int()),
  /** The server's own word on the whole stay, for the people who read its payments; null where a channel collects them. */
  payment_status: z.optional(z.nullable(z.enum(['unpaid', 'partial', 'paid', 'overpaid']))),
  /** On a stay with a rent schedule, the nights its billed months cover; absent once a refund has cut into one of them. */
  billed_nights: z.optional(z.object({ from: calendarDate, to: calendarDate })),
  guest_count_label: z.string(), total_label: z.optional(z.string()), status_label: z.optional(z.string()), channel: z.optional(z.enum(STAY_CHANNELS)), overbooked: z.optional(z.literal(true)), owed_minor: z.optional(amount),
  /** The booking's version, on a stay with nights at more than one home: its parts read at another version are out of date. */
  version: z.optional(z.int()),
  dues: z.optional(z.array(z.object({ from: calendarDate, to: calendarDate, owed: z.boolean(), label: z.string() }))), to: z.optional(path),
})

/** One home's part of a stay the host moved partway through: drawn on that home's row, with a continuation edge where the stay goes on at another home. */
const calendarStaySegment = z.extend(calendarStay, { segment_key: z.string().check(z.minLength(1)), continues_from: z.boolean(), continues_to: z.boolean() })

const calendarHomeRow = z.object({
  home: calendarHome, status_label: z.optional(z.string()), currency_fraction_digits: z.int().check(z.gte(0)).check(z.lte(3)), nights: z.array(calendarNight), /** What the home's name opens; absent where the viewer can open nothing for it. */ to: z.optional(path), night_editor: z.optional(nightEditor),
})

const calendarPriceLabel = z.object({ visible: z.string().check(z.minLength(1)), spoken: z.string().check(z.minLength(1)) })

export const homeCalendarWindowSchema = z.extend(calendarWindow, {
  homes: z.array(calendarHomeRow), bookings: z.array(calendarStay), segments: z.optional(z.array(calendarStaySegment)), manage: z.boolean(),
  calendar: z.object({ can_create_stay: z.boolean() }), presentation: calendarPresentationSchema,
  price_labels: z.record(z.string().check(z.regex(/^[A-Z]{3}$/)), z.record(z.string().check(z.regex(/^\d+$/)), calendarPriceLabel)),
  pagination: z.optional(z.object({ next_cursor: z.nullable(z.string()), total: z.optional(amount) })),
})

/** The upper bound is exclusive. */
/** The All Homes scope: the grid's document, the workspace's calendar modes, its first dates and the session they were read for. */
/** Days of the All Homes grid the calendar's document carries: a grid on a wide screen shows about five weeks. */
export const ALL_HOMES_FIRST_WINDOW_DAYS = 42
/** A phone draws about six days in portrait and uses the same range reader as it scrolls. */
export const ALL_HOMES_PHONE_FIRST_WINDOW_DAYS = 18
/** At 1440 × 900, the grid fits 16 visible or partially visible homes, with eight more in the opening page. */
export const ALL_HOMES_PAGE_SIZE = 24
export const ALL_HOMES_VISIBLE_DESKTOP_DAYS = 20
export const ALL_HOMES_VISIBLE_PHONE_DAYS = 6

export const homeCalendarScopeSchema = z.object({
  session_id: z.string().check(z.minLength(1)), all_homes: homeCalendarViewportSchema, all_homes_window: homeCalendarWindowSchema, calendar: calendarCapabilitiesSchema,
}).check(z.refine(scope => scope.all_homes_window.homes.every(({ home }) =>
  hasHomeCalendarToday(scope.all_homes.today_by_timezone, home.timezone)), { message: 'Missing home-local calendar date' }))

export function hasHomeCalendarToday(dates: HomeCalendarViewport['today_by_timezone'], timezone: string): boolean {
  return Boolean(dates && Object.hasOwn(dates, timezone))
}

export function homeCalendarToday(dates: HomeCalendarViewport['today_by_timezone'], timezone: string): string {
  if (!hasHomeCalendarToday(dates, timezone)) throw new Error('Missing home-local calendar date')
  return dates[timezone]!
}

export type CalendarWindow = z.infer<typeof calendarWindow>
export type HomeCalendarOperation = z.infer<typeof calendarOperation>
export type HomeCalendarViewport = z.infer<typeof homeCalendarViewportSchema>
export type HomeCalendarBookingSearch = z.infer<typeof homeCalendarBookingSearchSchema>
export type HomeCalendarWindow = z.infer<typeof homeCalendarWindowSchema>
export type CalendarHome = z.infer<typeof calendarHome>
export type CalendarNight = z.infer<typeof calendarNight>
export type CalendarPriceLabel = z.infer<typeof calendarPriceLabel>
export type CalendarStay = z.infer<typeof calendarStay>
export type CalendarStaySegment = z.infer<typeof calendarStaySegment>
export type CalendarPresentation = z.infer<typeof calendarPresentationSchema>
export type NightEditor = z.infer<typeof nightEditor>

// One atomic write takes at most eight statements per home, and a D1 batch holds 900.
const editorHomeIds = z.array(z.string().check(z.minLength(1)).check(z.refine(id => id.trim() === id))).check(z.minLength(1)).check(z.maxLength(100)).check(z.refine(ids => new Set(ids).size === ids.length))

/** The editor route transports the exact selected home IDs as a single query value. */
export function parseCalendarEditorHomeIds(value: unknown): string[] | null {
  if (typeof value !== 'string') return null
  let raw: unknown
  try { raw = JSON.parse(value) } catch { return null }
  const result = editorHomeIds.safeParse(raw)
  return result.success ? result.data : null
}

const placeDay = z.object({
  date: calendarDate, closed: z.boolean(), held: z.nullable(z.object({ kind: z.enum(['booked', 'hours', 'inactive', 'unscheduled']), text: z.string() })),
  booked: amount, free: z.nullable(amount), places_left: z.nullable(amount),
})
const calendarPlace = z.object({ kind: z.enum(['location', 'offering']), id: z.string().check(z.minLength(1)), name: z.string(), detail: z.string() })

/** The places grid's window: each location and offering with the days it shows. */
export const placesCalendarWindowSchema = z.looseObject((z.extend(calendarWindow, {
  places: z.array(z.object({ place: z.looseObject((calendarPlace).shape), days: z.array(placeDay) })), manage: z.boolean(),
})).shape)
export type PlacesCalendarWindow = z.infer<typeof placesCalendarWindowSchema>

/**
 * The All Homes grid's first dates, including a day before the opening home-local date.
 * The batch that reads them runs before the homes' timezones are known, so it reads `allHomesFirstReadRange`: every date
 * that window can cover, since today in any timezone is within a day of UTC's.
 */
export function allHomesFirstWindow(now: Date, timezone: string, days: number) {
  const from = addLocalDays(localDateAt(now, timezone), -1)
  return { from, to: addLocalDays(from, days) }
}

export function allHomesFirstReadRange(now: Date, days: number) {
  const today = localDateAt(now, 'UTC')
  return { from: addLocalDays(today, -2), to: addLocalDays(today, days) }
}

/** Where a link to a month opens the grid: another month at its first day, the business's current one at today, named by no date. */
export const allHomesMonthStart = (month: string | undefined, today: string) => month && month !== today.slice(0, 7) ? month + '-01' : undefined
