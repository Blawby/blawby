import type { DashboardPresentation } from '../../../shared/dashboard-presentation'

type Ink = DashboardPresentation['light']

/** A presentation's colours for the mode the screen draws in. */
export const inkOf = (presentation: { light: Ink; dark: Ink }, scheme: 'light' | 'dark'): Ink => presentation[scheme]
