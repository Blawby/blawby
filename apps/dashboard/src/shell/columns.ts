import { useInsertionEffect } from 'react'
import { Platform } from 'react-native'
import { data } from './breakpoints'

import { dashboardGridCss, dashboardGridId, type ColumnStep } from '../../../../shared/dashboard-grid'
export type { ColumnStep } from '../../../../shared/dashboard-grid'

const injected = new Set<string>()

/**
 * A web grid whose cells take their width from the grid's own width in the page's CSS (a container query), so the first frame has its columns and
 * nothing moves once the grid is measured. Each step's cells share the grid's content box less its gaps. Undefined in the apps, which lay a grid out
 * from its measured width.
 */
export function useColumns(key: string, gap: number, steps: readonly ColumnStep[] | undefined) {
  const web = Platform.OS === 'web' && steps !== undefined
  const id = web ? dashboardGridId(key, gap, steps) : undefined
  useInsertionEffect(() => {
    if (!id || !steps || injected.has(id)) return
    injected.add(id)
    const styleId = 'dashboard-grid-' + id
    if (document.getElementById(styleId)) return
    const style = document.createElement('style')
    style.id = styleId
    style.textContent = dashboardGridCss(id, gap, steps)
    document.head.appendChild(style)
  }, [id])
  return id ? { grid: data({ grid: id }), cell: data({ gridCell: id }) } : undefined
}
