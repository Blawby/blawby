import { useLayoutEffect, useMemo, useState, useSyncExternalStore, type RefObject } from 'react'
import { dashboardWidthQueries, type DashboardWidth } from '../../../../shared/dashboard-web-css'
import type { At, Breakpoints } from './breakpoints'
export type { At, Breakpoints } from './breakpoints'

let current: Breakpoints | undefined

function read(): Breakpoints {
  const next = { sm: widthNow('sm'), md: widthNow('md'), lg: widthNow('lg'), wide: widthNow('wide') }
  if (!current || current.sm !== next.sm || current.md !== next.md || current.lg !== next.lg || current.wide !== next.wide) current = next
  return current
}
function subscribe(notify: () => void) {
  const lists = Object.values(dashboardWidthQueries).map(query => matchMedia(query))
  for (const list of lists) list.addEventListener('change', notify)
  return () => { for (const list of lists) list.removeEventListener('change', notify) }
}

/** The attributes the page's own code reads: the shell's bars and panes, by name. */
export const data = (set: Record<string, string>): object => ({ dataSet: set })

/** A screen's widths, read from the browser and read again as they change. The shell reads none: the page's CSS arranges it (`useAt`). */
export function useBreakpoints(): Breakpoints {
  return useSyncExternalStore(subscribe, read)
}

const css = (value: unknown, unitless?: boolean) => value === undefined ? 'initial' : typeof value === 'number' && !unitless ? `${value}px` : String(value)
/**
 * A style's value below a width and from it, chosen by the page's CSS: of the two properties one is empty and the other unset at every width
 * (shared/dashboard-web-css.ts), so the value is the fallback of the unset one.
 */
const at: At = <T>(from: DashboardWidth, below: T, above: T, unitless?: boolean): T => `var(--below-${from},${css(below, unitless)}) var(--from-${from},${css(above, unitless)})` as T
/** The shell's values for the width: the same at every width on the web, where the page's CSS resolves them. */
export const useAt = (): At => at

/** Whether the window is at least `from` wide now: for a choice made as something opens, never for what is drawn. */
export const widthNow = (from: DashboardWidth) => matchMedia(dashboardWidthQueries[from]).matches

/** Whether the leaf `opened` names is a sheet over its index: decided below `lg` as it opens, and kept while it stays open. */
export function useSheet(opened: string | undefined): boolean {
  return useMemo(() => opened !== undefined && !widthNow('lg'), [opened])
}

/**
 * Whether a pane draws its screen, and so reads its document: the deepest pane at once, any other once the page's CSS shows it, and from then on
 * while it is held. A pane the width hides reads nothing until the reader can see it.
 */
export function useDrawn(frame: RefObject<unknown>, active: boolean): boolean {
  const [shown, setShown] = useState(false)
  useLayoutEffect(() => {
    if (shown || active) return
    const element = frame.current as Element | null
    if (!element) throw new Error('A pane is drawn without its frame')
    const visible = () => element.getClientRects().length > 0
    if (visible()) return setShown(true)
    const observer = new ResizeObserver(() => { if (visible()) { observer.disconnect(); setShown(true) } })
    observer.observe(element)
    return () => observer.disconnect()
  }, [shown, active, frame])
  return shown || active
}
