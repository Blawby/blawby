import { useInsertionEffect } from 'react'
import { Platform } from 'react-native'
import { data } from './breakpoints'

/** From a grid width, a number of columns, each at most `max` wide where it has one. */
export type ColumnStep = readonly [from: number, columns: number, max?: number]

const injected = new Set<string>()

/**
 * A web grid whose cells take their width from the grid's own width in the page's CSS (a container query), so the first frame has its columns and
 * nothing moves once the grid is measured. Each step's cells share the grid's content box less its gaps. Undefined in the apps, which lay a grid out
 * from its measured width.
 */
export function useColumns(key: string, gap: number, steps: readonly ColumnStep[] | undefined) {
  const web = Platform.OS === 'web' && steps !== undefined
  const id = web ? `${key}-${gap}-${steps.map(step => step.join('_')).join('-')}` : undefined
  useInsertionEffect(() => {
    if (!id || !steps || injected.has(id)) return
    injected.add(id)
    const cell = `[data-grid-cell="${id}"]`
    let css = `[data-grid="${id}"]{container-type:inline-size}`
    for (const [from, columns, max] of steps) {
      const share = columns === 1 ? '100cqw' : `calc((100cqw - ${(columns - 1) * gap}px) / ${columns})`
      const rule = `${cell}{width:${max ? `min(${max}px, ${share})` : share}}`
      css += from ? `@container (min-width: ${from}px){${rule}}` : rule
    }
    const style = document.createElement('style')
    style.textContent = css
    document.head.appendChild(style)
  }, [id])
  return id ? { grid: data({ grid: id }), cell: data({ gridCell: id }) } : undefined
}
