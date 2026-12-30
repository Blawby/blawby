import type { DashboardLayoutStyle } from './dashboard-layout'

/** From a grid width, a number of columns, each at most `max` wide where it has one. */
export type ColumnStep = readonly [from: number, columns: number, max?: number]

export function layoutGridSteps(style: DashboardLayoutStyle): ColumnStep[] {
  const gap = Number(style.gap ?? 0), single = Number(style.single_column_below ?? 0), min = Number(style.min_column_width ?? 0)
  const max = style.max_column_width === undefined ? undefined : Number(style.max_column_width)
  const steps: ColumnStep[] = [[0, 1]]
  if (min) for (let columns = 2; columns <= 12; columns++) steps.push([Math.max(single, columns * min + (columns - 1) * gap), columns, max])
  return steps
}

export const dashboardGridId = (key: string, gap: number, steps: readonly ColumnStep[]) => `${key}-${gap}-${steps.map(step => step.join('_')).join('-')}`

export function dashboardGridCss(id: string, gap: number, steps: readonly ColumnStep[]) {
  const cell = `[data-grid-cell="${id}"]`
  let css = `[data-grid="${id}"]{container-type:inline-size}`
  for (const [from, columns, max] of steps) {
    const share = columns === 1 ? '100cqw' : `calc((100cqw - ${(columns - 1) * gap}px) / ${columns})`
    const rule = `${cell}{width:${max ? `min(${max}px, ${share})` : share}}`
    css += from ? `@container (min-width: ${from}px){${rule}}` : rule
  }
  return css
}
