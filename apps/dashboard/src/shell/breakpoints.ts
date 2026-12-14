import type React from 'react'
import { DASHBOARD_THREE_PANE_WIDTH } from '../../../../shared/dashboard-presentation'
import type { DashboardWidth } from '../../../../shared/dashboard-web-css'
import { Dimensions, useWindowDimensions } from 'react-native'

const widths: Record<DashboardWidth, number> = { sm: 640, md: 768, lg: 1024, wide: DASHBOARD_THREE_PANE_WIDTH }

/** The widths a screen changes at, and the one that admits a third pane. */
export type Breakpoints = Record<DashboardWidth, boolean>

/** The attributes the web page's own code reads; the apps have no page. */
export const data = (_set: Record<string, string>): object => ({})

export function useBreakpoints(): Breakpoints {
  const { width } = useWindowDimensions()
  return { sm: width >= widths.sm, md: width >= widths.md, lg: width >= widths.lg, wide: width >= widths.wide }
}

/** A style's value below a width and from it. A number is a length unless `unitless` says it is a count, as a flex grow is. */
export type At = <T>(from: DashboardWidth, below: T, above: T, unitless?: boolean) => T
/** The shell's values for the width: the apps read the window's width. */
export function useAt(): At {
  const bp = useBreakpoints()
  return (from, below, above) => bp[from] ? above : below
}

/** Whether the window is at least `from` wide now: for a choice made as something opens, never for what is drawn. */
export const widthNow = (from: DashboardWidth) => Dimensions.get('window').width >= widths[from]

/** Whether the leaf `opened` names is a sheet over its index now: below `lg`. */
export function useSheet(opened: string | undefined): boolean {
  return !useBreakpoints().lg && opened !== undefined
}

/** A pane hidden by the width: `whenShown` is undefined while it shows, or settles as it shows again. */
export type WhenShown = () => Promise<void> | undefined
const always: WhenShown = () => undefined
/** Whether a pane draws its screen, and when its reads may go out: the apps draw every pane they hold, and read at once. */
export const useShown = (_frame: React.RefObject<unknown>, _active: boolean): [drawn: boolean, whenShown: WhenShown] => [true, always]
