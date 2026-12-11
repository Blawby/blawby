import { z } from 'zod'
import { STAY_CHANNELS } from './stay-channels.ts'
import { isValidCalendarDate } from './calendar-date.ts'
import { calendarPresentationSchema } from './dashboard-presentation.ts'
import { calendarCapabilitiesSchema } from './calendar-capabilities.ts'

const calendarDate = z.string().refine(isValidCalendarDate)
const path = z.string().regex(/^\/(?!\/)/)
const positive = z.int().positive()
const amount = z.int().nonnegative()
const calendarWindow = z.object({ from: calendarDate, to: calendarDate })

const calendarOperation = z.object({
  endpoint: path, anchor: calendarDate, max_days: positive,
})

export const homeCalendarViewportSchema = z.object({
  organization_id: z.string().min(1),
  timezone: z.string().min(1),
  locale: z.string().min(1),
  today: calendarDate,
  search: z.string().optional(),
  booking_search: z.object({
    endpoint: path, label: z.string(), results_label: z.string(), loading_label: z.string(),
    empty_label: z.string(), empty_image: z.string().optional(), error_label: z.string(), more_label: z.string(),
  }),
  airbnb_setup: z.object({ to: path, label: z.string() }).optional(),
  viewport: calendarOperation,
  presentation: calendarPresentationSchema,
  settings_to: path.optional(),
  add_stay_to: path.optional(),
  /** One home's calendar goes back to every home. */
  back_to: path.optional(),
  labels: z.object({
    previous: z.string(), next: z.string(), today: z.string(), retry: z.string(), available: z.string(),
    blocked: z.string(), held: z.string(), overbooked: z.string().optional(), edit_selection: z.string(), cancel: z.string(), loading: z.string(),
    load_error: z.string(), empty: z.string(), no_price: z.string(), select_nights: z.string(),
    search_homes: z.string(), add_stay: z.string(), close: z.string(), minimum_nights: z.string(),
    month: z.string(), previous_year: z.string(), next_year: z.string(), view: z.string(), places: z.string(),
    /** The empty grid's picture. */
    empty_image: z.string().optional(),
    /** A selection's words: "{value_1} selected" homes, its length in days, and why a member who cannot edit nights sees Edit disabled. */
    selected: z.string().optional(), one_day: z.string().optional(), days: z.string().optional(), cannot_edit: z.string().optional(),
    /** One home's Back, and what a search of the homes says when none match. */
    back: z.string().optional(), no_match: z.string().optional(),
  }),
})

export const homeCalendarBookingSearchSchema = z.object({
  bookings: z.array(z.object({
    booking_id: z.string().min(1), product_id: z.string().min(1), unit: z.enum(['nights', 'slot']), guest_name: z.string().nullable(),
    product_name: z.string(), status: z.string(), status_label: z.string().nullable(), day: calendarDate, to: path,
  })),
  pagination: z.object({ next_offset: amount.nullable() }),
})

const calendarHome = z.object({
  product_id: z.string().min(1), name: z.string(), internal_name: z.string(), timezone: z.string().min(1),
  currency: z.string().regex(/^[A-Z]{3}$/), base_price_minor: amount.nullable(), min_nights: positive,
  address: z.object({ address: z.string(), city: z.string().nullable() }).nullable(),
  photos: z.array(z.object({ url: z.string(), alt_text: z.string().nullable() })),
})

const calendarNight = z.object({
  date: calendarDate, available: z.boolean(), booking_id: z.string().nullable(), closed: z.boolean(),
  price_minor: amount.nullable(), min_stay_arrival: positive, max_stay: positive.nullable(),
  closed_to_arrival: z.boolean(), closed_to_departure: z.boolean(), source: z.enum(['host', 'import']).nullable(),
  channel: z.object({ state: z.enum(['pending', 'pushed', 'needs_review']), detail: z.string().nullable() }).nullable(),
})

const nightEditor = z.object({
  to: path, path, method: z.literal('PUT'), readback: path, can_edit_price: z.boolean(),
})

const calendarStay = z.object({
  unit: z.literal('nights'), booking_id: z.string().min(1), product_id: z.string().min(1),
  status: z.string(), guest_name: z.string().nullable(), adults: amount, children: amount,
  check_in_date: calendarDate, check_out_date: calendarDate,
  guest_count_label: z.string(), channel: z.enum(STAY_CHANNELS).optional(), overbooked: z.literal(true).optional(), owed_minor: amount.optional(), to: path.optional(),
})

const calendarHomeRow = z.object({
  home: calendarHome, currency_fraction_digits: z.int().min(0).max(3), nights: z.array(calendarNight), to: path, night_editor: nightEditor.optional(),
})

const calendarPriceLabel = z.object({ visible: z.string().min(1), spoken: z.string().min(1) })

export const homeCalendarWindowSchema = calendarWindow.extend({
  homes: z.array(calendarHomeRow), bookings: z.array(calendarStay), manage: z.boolean(),
  calendar: z.object({ can_create_stay: z.boolean() }), presentation: calendarPresentationSchema,
  price_labels: z.record(z.string().regex(/^[A-Z]{3}$/), z.record(z.string().regex(/^\d+$/), calendarPriceLabel)),
})

/** The upper bound is exclusive. */
/** The All Homes scope: the grid's document, the workspace's calendar modes, its first dates and the session they were read for. */
/** Days of the All Homes grid the calendar's document carries: a grid on a wide screen shows about five weeks. */
export const ALL_HOMES_FIRST_WINDOW_DAYS = 42

export const homeCalendarScopeSchema = z.object({
  session_id: z.string().min(1), all_homes: homeCalendarViewportSchema, all_homes_window: homeCalendarWindowSchema, calendar: calendarCapabilitiesSchema,
})

export type CalendarWindow = z.infer<typeof calendarWindow>
export type HomeCalendarOperation = z.infer<typeof calendarOperation>
export type HomeCalendarViewport = z.infer<typeof homeCalendarViewportSchema>
export type HomeCalendarBookingSearch = z.infer<typeof homeCalendarBookingSearchSchema>
export type HomeCalendarWindow = z.infer<typeof homeCalendarWindowSchema>
export type CalendarHome = z.infer<typeof calendarHome>
export type CalendarNight = z.infer<typeof calendarNight>
export type CalendarPriceLabel = z.infer<typeof calendarPriceLabel>
export type CalendarStay = z.infer<typeof calendarStay>
export type CalendarPresentation = z.infer<typeof calendarPresentationSchema>
export type NightEditor = z.infer<typeof nightEditor>

// One atomic write takes at most eight statements per home, and a D1 batch holds 900.
const editorHomeIds = z.array(z.string().min(1).refine(id => id.trim() === id)).min(1).max(100)
  .refine(ids => new Set(ids).size === ids.length)

/** The editor route transports the exact selected home IDs as a single query value. */
export function parseCalendarEditorHomeIds(value: unknown): string[] | null {
  if (typeof value !== 'string') return null
  let raw: unknown
  try { raw = JSON.parse(value) } catch { return null }
  const result = editorHomeIds.safeParse(raw)
  return result.success ? result.data : null
}

const placeDay = z.object({
  date: calendarDate, closed: z.boolean(), held: z.object({ kind: z.enum(['booked', 'hours', 'inactive', 'unscheduled']), text: z.string() }).nullable(),
  booked: amount, free: amount.nullable(), places_left: amount.nullable(),
})
const calendarPlace = z.object({ kind: z.enum(['location', 'offering']), id: z.string().min(1), name: z.string(), detail: z.string() })

/** The places grid's window: each location and offering with the days it shows. */
export const placesCalendarWindowSchema = calendarWindow.extend({
  places: z.array(z.object({ place: calendarPlace.passthrough(), days: z.array(placeDay) })), manage: z.boolean(),
}).passthrough()
export type PlacesCalendarWindow = z.infer<typeof placesCalendarWindowSchema>
