import { z } from 'zod/mini'
import './zod'

export const dashboardDocumentReferenceSchema = z.object({
  kind: z.enum(['catalog_screen', 'agenda', 'layout']),
  endpoint: z.string().check(z.startsWith('/api/')),
  refresh_interval_seconds: z.optional(z.int().check(z.positive())),
})

export const dashboardButtonSchema = z.object({
  corner_radius: z.number().check(z.nonnegative()), min_height: z.number().check(z.positive()),
  horizontal_padding: z.number().check(z.nonnegative()), label_size: z.number().check(z.positive()),
})

const palette = z.object({ background: z.string(), card: z.string(), text: z.string(), body: z.string(), secondary: z.string(), border: z.string(), muted: z.string(), card_border: z.string(), field_border: z.string(), accent: z.string(), comparison_accent: z.string(), rating_accent: z.string(),
  /** Vue's amber warning: a shortage before a stay, pages with tasks waiting, a booking still pending. */
  warning_accent: z.string(),
  /** A finished or signed state, green as Vue's success. */
  success_accent: z.string(),
  /** Words and glyphs on an accent fill: a primary or destructive button, a direct stay's bar. */
  on_accent: z.string(),
  /** A control that can't be used yet: its words, and the fill of a filled one. Dimming is a colour, never an opacity. */
  disabled: z.string(), disabled_fill: z.string(),
  /** A night that can't be booked, and today's column, as solid fills under their words. */
  closed_fill: z.string(), today_fill: z.string(),
  /** The veil behind a sheet or over a photo, the words and glyphs drawn on it, and every shadow. */
  scrim: z.string(), on_scrim: z.string(), shadow: z.string() })
/** Native dashboard presentation is composed by the platform; iOS applies accessibility scaling. */
export const dashboardPresentationSchema = z.object({
  gap: z.number(), minimum_card_width: z.number(), card_padding: z.number(), card_height: z.number(), corner_radius: z.number(),
  title_size: z.number(), body_size: z.number(), value_size: z.number(), shadow_radius: z.number(), shadow_opacity: z.number(), shadow_offset_y: z.number(), card_border_width: z.number(),
  light: palette, dark: palette,
})

const positiveDimension = z.int().check(z.positive())
export const calendarPresentationSchema = z.object({
  title: z.string(), settings_label: z.string(), row_height: positiveDimension, home_column_width: positiveDimension,
  day_column_width: positiveDimension, day_header_height: positiveDimension,
  filter_control_height: positiveDimension, theme: dashboardPresentationSchema,
})
