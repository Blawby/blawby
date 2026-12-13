import { dashboardPresentation, type DashboardPresentation } from '../../../shared/dashboard-presentation'
import { dashboardInkVariable, dashboardInkVariables } from '../../../shared/dashboard-web-css'

type Ink = DashboardPresentation['light']

// The page's CSS holds each mode's colours (shared/dashboard-web-css.ts), so what is drawn names the property and the browser fills in the mode.
const variables = (): Ink => Object.freeze({ ...dashboardPresentation.light, ...Object.fromEntries(dashboardInkVariables.map(key => [key, `var(${dashboardInkVariable(key)})`])) })
const inks = { light: variables(), dark: variables() }

export const inkOf = (_presentation: { light: Ink; dark: Ink }, scheme: 'light' | 'dark'): Ink => inks[scheme]
export const isDark = (ink: Ink, _presentation: { dark: Ink }): boolean => ink === inks.dark
