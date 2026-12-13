import type { DashboardPresentation } from '../../../shared/dashboard-presentation'

type Ink = DashboardPresentation['light']

/** A presentation's colours for the mode the screen draws in. */
export const inkOf = (presentation: { light: Ink; dark: Ink }, scheme: 'light' | 'dark'): Ink => presentation[scheme]
/** Whether `ink` is the presentation's dark colours: a document's own light and dark pairs (a chart's parts, a swatch) follow it. */
export const isDark = (ink: Ink, presentation: { dark: Ink }): boolean => ink.background === presentation.dark.background
