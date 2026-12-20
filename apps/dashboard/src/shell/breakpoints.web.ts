import { useCallback, useLayoutEffect, useState, useSyncExternalStore, type RefObject } from 'react'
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

/**
 * Whether the leaf `opened` names is a sheet over its index now: below `lg`. The page's CSS draws it as one; this is only for what CSS cannot
 * say, that it is a modal dialog (its role, the panes it makes inert, Escape and focus).
 */
export function useSheet(opened: string | undefined): boolean {
  return !useBreakpoints().lg && opened !== undefined
}

/** A pane hidden by the width: `whenShown` is undefined while it shows, or settles as it shows again. */
export type WhenShown = () => Promise<void> | undefined

/**
 * Whether a pane draws its screen, and when its reads may go out. The deepest pane draws at once, any other once the page's CSS shows it, and
 * keeps its screen and state from then on. While the width hides it, its reads wait (`whenShown`), so its refreshes go out once it shows again.
 */
export function useShown(frame: RefObject<unknown>, active: boolean): [drawn: boolean, whenShown: WhenShown] {
  const [drawn, setDrawn] = useState(false)
  const [gate] = useState(() => ({ shown: true, showing: undefined as Promise<void> | undefined, show: () => {} }))
  useLayoutEffect(() => {
    const element = frame.current as Element | null
    if (!element) throw new Error('A pane is drawn without its frame')
    const look = () => {
      const shown = active || element.getClientRects().length > 0
      if (shown && !gate.shown) { gate.show(); gate.showing = undefined }
      gate.shown = shown
      if (shown) setDrawn(true)
    }
    look()
    const observer = new ResizeObserver(look)
    observer.observe(element)
    return () => observer.disconnect()
  }, [active, frame, gate])
  const whenShown = useCallback<WhenShown>(() => gate.shown ? undefined : gate.showing ??= new Promise(settle => { gate.show = settle }), [gate])
  return [drawn || active, whenShown]
}

const FINE_POINTER = '(any-pointer: fine)'
const pointerChanges = (notify: () => void) => {
  const list = matchMedia(FINE_POINTER)
  list.addEventListener('change', notify)
  return () => list.removeEventListener('change', notify)
}
/** Whether any pointer here can drag a file onto the page: a mouse or trackpad, including one on a tablet or a touch laptop, read again as one is attached. */
export function useFinePointer(): boolean {
  return useSyncExternalStore(pointerChanges, () => matchMedia(FINE_POINTER).matches)
}
