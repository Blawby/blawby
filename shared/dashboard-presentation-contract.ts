import { DASHBOARD_COLOR } from './dashboard-web-css'
import { z } from 'zod/mini'
import './zod'
import { DASHBOARD_READ_AHEAD_LIMIT } from './dashboard-presentation'

export const dashboardReadAheadSchema = z.optional(z.array(z.string().check(z.startsWith('/dashboard/'))).check(z.maxLength(DASHBOARD_READ_AHEAD_LIMIT)))

export const dashboardDocumentReferenceSchema = z.object({
  kind: z.enum(['catalog_screen', 'agenda', 'layout']),
  endpoint: z.string().check(z.startsWith('/api/')),
  refresh_interval_seconds: z.optional(z.int().check(z.positive())),
})

export const dashboardButtonSchema = z.object({
  corner_radius: z.number().check(z.nonnegative()), min_height: z.number().check(z.positive()),
  horizontal_padding: z.number().check(z.nonnegative()), label_size: z.number().check(z.positive()),
})

/** A colour, in the one grammar the page writes into its style element (DASHBOARD_COLOR). */
const color = z.string().check(z.regex(DASHBOARD_COLOR))
export const dashboardPaletteSchema = z.object({ background: color, card: color, text: color, body: color, secondary: color, border: color, muted: color, card_border: color, field_border: color, accent: color, comparison_accent: color, rating_accent: color,
  /** A chart's period and the one before it: near black and grey, the two lines Airbnb draws. */
  chart_line: color, chart_comparison: color,
  /** Vue's amber warning: a shortage before a stay, pages with tasks waiting, a booking still pending. */
  warning_accent: color,
  /** A finished or signed state, green as Vue's success. */
  success_accent: color,
  /** Words and glyphs on an accent fill: a primary or destructive button. */
  on_accent: color,
  /** A control that can't be used yet: its words, and the fill of a filled one. Dimming is a colour, never an opacity. */
  disabled: color, disabled_fill: color,
  /** A night that can't be booked, and today's column, as solid fills under their words. */
  closed_fill: color, today_fill: color,
  /** The veil behind a sheet or over a photo, the words and glyphs drawn on it, and every shadow. */
  scrim: color, on_scrim: color, shadow: color,
  /** A stay's bar on the calendar by what its payment says, and the words and glyphs on it. */
  bar_unknown_fill: color, bar_unknown_ink: color, bar_paid_fill: color, bar_paid_ink: color,
  bar_upcoming_fill: color, bar_upcoming_ink: color, bar_overdue_fill: color, bar_overdue_ink: color })
/** Native dashboard presentation is composed by the platform; iOS applies accessibility scaling. */
export const dashboardPresentationSchema = z.object({
  gap: z.number(), minimum_card_width: z.number(), card_padding: z.number(), card_height: z.number(), corner_radius: z.number(),
  title_size: z.number(), body_size: z.number(), value_size: z.number(), shadow_radius: z.number(), shadow_opacity: z.number(), shadow_offset_y: z.number(), card_border_width: z.number(),
  light: dashboardPaletteSchema, dark: dashboardPaletteSchema,
})

const positiveDimension = z.int().check(z.positive())
export const calendarPresentationSchema = z.object({
  title: z.string(), settings_label: z.string(), row_height: positiveDimension, home_column_width: positiveDimension,
  compact_home_column_width: z.optional(positiveDimension), day_column_width: positiveDimension, day_header_height: positiveDimension,
  filter_control_height: positiveDimension, theme: dashboardPresentationSchema,
})
