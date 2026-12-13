import { DASHBOARD_THREE_PANE_WIDTH } from '../../../../shared/dashboard-presentation'
import { useSyncExternalStore } from 'react'

export type { Breakpoints } from './breakpoints'
import type { Breakpoints } from './breakpoints'

import { dashboardWidthQueries } from '../../../../shared/dashboard-web-css'

const queries = { ...dashboardWidthQueries, wide: `(min-width: ${DASHBOARD_THREE_PANE_WIDTH}px)` } as const
// The server cannot know the width: it opens the panes a desktop does and draws both bars, and the page's CSS shows the one for the width. Once the
// browser has answered it draws only that bar, and the page's CSS still sets every width-dependent value.
const server: Breakpoints = { sm: true, md: true, lg: true, wide: false, known: false }
let current: Breakpoints | undefined

function read(): Breakpoints {
  const next = { sm: matchMedia(queries.sm).matches, md: matchMedia(queries.md).matches, lg: matchMedia(queries.lg).matches, wide: matchMedia(queries.wide).matches, known: true }
  if (!current || current.sm !== next.sm || current.md !== next.md || current.lg !== next.lg || current.wide !== next.wide) current = next
  return current
}
function subscribe(notify: () => void) {
  const lists = Object.values(queries).map(query => matchMedia(query))
  for (const list of lists) list.addEventListener('change', notify)
  return () => { for (const list of lists) list.removeEventListener('change', notify) }
}

/** The attributes the page's own code reads: the shell's bars and panes, by name. */
export const data = (set: Record<string, string>): object => ({ dataSet: set })

const css = (value: unknown) => value === undefined ? 'initial' : typeof value === 'number' ? `${value}px` : String(value)
/**
 * A style's value below a width and from it, chosen by the page's CSS: of the two properties one is empty and the other unset at every width
 * (shared/dashboard-web-css.ts), so the value is the fallback of the unset one.
 */
export const at = <T>(_bp: Breakpoints, from: 'sm' | 'md' | 'lg', below: T, above: T): T => `var(--below-${from},${css(below)}) var(--from-${from},${css(above)})` as T

export function useBreakpoints(): Breakpoints {
  return useSyncExternalStore(subscribe, read, () => server)
}
