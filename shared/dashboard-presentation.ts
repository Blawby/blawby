import type { z } from 'zod/mini'
import type { calendarPresentationSchema, dashboardButtonSchema, dashboardDocumentReferenceSchema, dashboardPresentationSchema } from './dashboard-presentation-contract'

export type DashboardDocumentReference = z.infer<typeof dashboardDocumentReferenceSchema>
export interface DashboardDocumentLink { to: string; document: DashboardDocumentReference }

export const DASHBOARD_READ_AHEAD_LIMIT = 7

/** The destinations a document asks the dashboard to prepare before the first tap. */
export function readAheadRoutes(value: unknown): string[] {
  if (typeof value !== 'object' || value === null) return []
  const { screen, read_ahead } = value as { screen?: { read_ahead?: unknown }; read_ahead?: unknown }
  const routes = screen?.read_ahead ?? read_ahead
  return Array.isArray(routes) ? routes.filter((route): route is string => typeof route === 'string').slice(0, DASHBOARD_READ_AHEAD_LIMIT) : []
}

export const dashboardButton: z.infer<typeof dashboardButtonSchema> = {
  corner_radius: 8, min_height: 48, horizontal_padding: 16, label_size: 15,
}

export const dashboardFontFamily = 'Poppins'

/** Every calendar view's header actions (view, add, settings, search, filters): filled circles, five beside a whole short month label at 375. */
export const dashboardHeaderButton = { size: 40, icon: 20 } as const

export const dashboardStatusDot = { width: 8, height: 8, borderRadius: 4 } as const
export const bookingStatusInk = { success: 'success_accent', warning: 'warning_accent', error: 'accent', neutral: 'secondary' } as const

/** The one filter pill, used by the dashboard renderer and its first frame: filled in the `border` grey with no edge, as Airbnb's, and in the text colour when chosen. */
export const dashboardFilterChip = {
  min_height: 44, padding_x: 16, radius: 22,
  font_family: dashboardFontFamily, font_weight: 600, font_size: 14, line_height: 20,
} as const

/**
 * Blawby's platform theme (assets/css/base.css): white and navy cards with no
 * visible border, coral as the one accent. The border is 1pt in the card's own
 * colour: released iOS builds require every dimension to be positive.
 */
export const dashboardPresentation: z.infer<typeof dashboardPresentationSchema> = {
  gap: 12, minimum_card_width: 160, card_padding: 16, card_height: 184, corner_radius: 16,
  title_size: 17, body_size: 14, value_size: 16, shadow_radius: 16, shadow_opacity: 0.1, shadow_offset_y: 6, card_border_width: 1,
  // Every word token is at least 4.5:1 and every field edge 3:1 on the background, card and muted grounds it is drawn on (WCAG AA), in both modes. A stay bar's fills are quiet tints of `text` or `border`, `success_accent`, `warning_accent` and `accent`.
  light: { background: '#FFFFFF', card: '#FFFFFF', text: '#1F2547', body: '#454864', secondary: '#5B5E73', border: '#EBEBEB', muted: '#F7F7F7', card_border: '#FFFFFF', field_border: '#8E8E97', accent: '#D0352A', comparison_accent: '#4A5380', rating_accent: '#1A7A7A', chart_line: '#222222', chart_comparison: '#6A6A6A', warning_accent: '#B45309',
    success_accent: '#15803D', on_accent: '#FFFFFF', disabled: '#6A6D7F', disabled_fill: '#F1F1F3', closed_fill: '#E2E3E9', today_fill: '#E0F2FE', scrim: '#10152775', on_scrim: '#FFFFFF', shadow: '#000000',
    bar_unknown_fill: '#C4CAE0', bar_unknown_ink: '#1F2547', bar_paid_fill: '#9BD9A7', bar_paid_ink: '#1F2547', bar_upcoming_fill: '#FFCE83', bar_upcoming_ink: '#1F2547', bar_overdue_fill: '#F8A599', bar_overdue_ink: '#1F2547' },
  dark: { background: '#0F1225', card: '#1F2547', text: '#EEF0F8', body: '#C4C6DE', secondary: '#AEB5D3', border: '#2C3360', muted: '#141836', card_border: '#1F2547', field_border: '#868692', accent: '#FF614F', comparison_accent: '#9CA4C6', rating_accent: '#5DCBCB', chart_line: '#F7F7F7', chart_comparison: '#B0B0B0', warning_accent: '#FBBF24',
    success_accent: '#4ADE80', on_accent: '#0F1225', disabled: '#9096B6', disabled_fill: '#171C38', closed_fill: '#2A3050', today_fill: '#152A43', scrim: '#10152775', on_scrim: '#FFFFFF', shadow: '#000000',
    bar_unknown_fill: '#2C3360', bar_unknown_ink: '#EEF0F8', bar_paid_fill: '#73C78A', bar_paid_ink: '#0F1225', bar_upcoming_fill: '#EFC467', bar_upcoming_ink: '#0F1225', bar_overdue_fill: '#EA7E6E', bar_overdue_ink: '#0F1225' },
}
export type DashboardPresentation = z.infer<typeof dashboardPresentationSchema>

/** The widths in CSS pixels the shell changes at, on the web and in the apps: the theme's own `sm`, `md` and `lg`, and `wide`, which admits a third pane. */
export const dashboardWidths = { sm: 640, md: 768, lg: 1024, wide: 1280 } as const
export type DashboardWidth = keyof typeof dashboardWidths
/** The percent of the width an index takes beside the level it opened, by kind of screen: an editor's summary cards beside the field they open, as Vue's editor drew them, and any other pair halved. */
export const dashboardPaneSplit = { editor: 39, pair: 50 } as const
export type DashboardPaneKind = keyof typeof dashboardPaneSplit

/** A dense operational grid: header controls share one toolbar above pinned dates. */
export const calendarPresentation: z.infer<typeof calendarPresentationSchema> = {
  title: 'All homes', settings_label: 'Calendar settings', row_height: 64, home_column_width: 188, compact_home_column_width: 134,
  day_column_width: 64, day_header_height: 40, filter_control_height: 44, theme: dashboardPresentation,
}
