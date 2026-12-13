import { DASHBOARD_THREE_PANE_WIDTH } from '../../../../shared/dashboard-presentation'
import { useWindowDimensions } from 'react-native'

/** The two widths that change the shell's structure, and the one that admits a third pane. */
export interface Breakpoints {
  sm: boolean; md: boolean; lg: boolean; wide: boolean
  /** False while the width is not known (the server's drawing): what is drawn then holds both arrangements, and the page's CSS (shared/dashboard-web-css.ts) shows one. */
  known: boolean
}

/** The attributes the web page's own code reads; the apps have no page. */
export const data = (_set: Record<string, string>): object => ({})

/** A style's value below a width and from it. */
export const at = <T>(bp: Breakpoints, from: 'sm' | 'md' | 'lg', below: T, above: T): T => bp[from] ? above : below

export function useBreakpoints(): Breakpoints {
  const { width } = useWindowDimensions()
  return { sm: width >= 640, md: width >= 768, lg: width >= 1024, wide: width >= DASHBOARD_THREE_PANE_WIDTH, known: true }
}
