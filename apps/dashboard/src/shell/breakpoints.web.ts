import { DASHBOARD_THREE_PANE_WIDTH } from '../../../../shared/dashboard-presentation'
import { useSyncExternalStore } from 'react'

export type { Breakpoints } from './breakpoints'
import type { Breakpoints } from './breakpoints'

// The theme's own `md` and `lg` (assets/css/base.css), so the script and the page's CSS agree where a width begins.
const queries = { sm: '(min-width: 40rem)', md: '(min-width: 48rem)', lg: '(min-width: 64rem)', wide: `(min-width: ${DASHBOARD_THREE_PANE_WIDTH}px)` } as const
// The server cannot know the width: it draws the desktop shell, and the page's CSS hides what a phone does not show until the browser has answered.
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

/** The attributes the page's CSS keys on (assets/css/dashboard.css). */
export const data = (set: Record<string, string>): object => ({ dataSet: set })

export function useBreakpoints(): Breakpoints {
  return useSyncExternalStore(subscribe, read, () => server)
}
