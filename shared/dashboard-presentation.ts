import { z } from 'zod'

export const dashboardDocumentReferenceSchema = z.object({
  kind: z.enum(['catalog_screen', 'agenda', 'layout']),
  endpoint: z.string().startsWith('/api/'),
  refresh_interval_seconds: z.number().int().positive().optional(),
})
export type DashboardDocumentReference = z.infer<typeof dashboardDocumentReferenceSchema>
export interface DashboardDocumentLink { to: string; document: DashboardDocumentReference }

export const dashboardButtonSchema = z.object({
  corner_radius: z.number().nonnegative(), min_height: z.number().positive(),
  horizontal_padding: z.number().nonnegative(), label_size: z.number().positive(),
})
export const dashboardButton: z.infer<typeof dashboardButtonSchema> = {
  corner_radius: 8, min_height: 48, horizontal_padding: 16, label_size: 15,
}

const palette = z.object({ background: z.string(), card: z.string(), text: z.string(), body: z.string(), secondary: z.string(), border: z.string(), muted: z.string(), card_border: z.string(), field_border: z.string(), accent: z.string(), comparison_accent: z.string(), rating_accent: z.string(),
  /** Vue's amber warning: a shortage before a stay, pages with tasks waiting, a booking still pending. */
  warning_accent: z.string() })
/** Native dashboard presentation is composed by the platform; iOS applies accessibility scaling. */
export const dashboardPresentationSchema = z.object({
  gap: z.number(), minimum_card_width: z.number(), card_padding: z.number(), card_height: z.number(), corner_radius: z.number(),
  title_size: z.number(), body_size: z.number(), value_size: z.number(), shadow_radius: z.number(), shadow_opacity: z.number(), shadow_offset_y: z.number(), card_border_width: z.number(),
  light: palette, dark: palette,
})
/**
 * Blawby's platform theme (assets/css/base.css): white and navy cards with no
 * visible border, coral as the one accent. The border is 1pt in the card's own
 * colour: released iOS builds require every dimension to be positive.
 */
export const dashboardPresentation = dashboardPresentationSchema.parse({
  gap: 12, minimum_card_width: 160, card_padding: 16, card_height: 184, corner_radius: 16,
  title_size: 17, body_size: 14, value_size: 16, shadow_radius: 16, shadow_opacity: 0.1, shadow_offset_y: 6, card_border_width: 1,
  light: { background: '#FFFFFF', card: '#FFFFFF', text: '#1F2547', body: '#454864', secondary: '#5B5E73', border: '#EBEBEB', muted: '#F7F7F7', card_border: '#FFFFFF', field_border: '#8E8E97', accent: '#EE4237', comparison_accent: '#4A5380', rating_accent: '#239595', warning_accent: '#B45309' },
  dark: { background: '#0F1225', card: '#1F2547', text: '#EEF0F8', body: '#C4C6DE', secondary: '#9CA4C6', border: '#2C3360', muted: '#141836', card_border: '#1F2547', field_border: '#64646E', accent: '#FF614F', comparison_accent: '#9CA4C6', rating_accent: '#5DCBCB', warning_accent: '#FBBF24' },
})
export type DashboardPresentation = z.infer<typeof dashboardPresentationSchema>

/** The percent of the width an index takes beside the level it opened, by kind of screen: an editor's summary cards beside the field they open, as Vue's editor drew them, and any other pair halved. */
export const dashboardPaneSplit = { editor: 39, pair: 50 } as const
export type DashboardPaneKind = keyof typeof dashboardPaneSplit

const positiveDimension = z.int().positive()
export const calendarPresentationSchema = z.object({
  title: z.string(), settings_label: z.string(), row_height: positiveDimension, home_column_width: positiveDimension,
  day_column_width: positiveDimension, day_header_height: positiveDimension,
  filter_control_height: positiveDimension, theme: dashboardPresentationSchema,
})

/** A dense operational grid: header controls share one toolbar above pinned dates. */
export const calendarPresentation = calendarPresentationSchema.parse({
  title: 'All homes', settings_label: 'Calendar settings', row_height: 48, home_column_width: 188,
  day_column_width: 64, day_header_height: 40, filter_control_height: 44, theme: dashboardPresentation,
})
