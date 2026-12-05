import { dashboardPresentation } from '~/shared/dashboard-presentation'
import { earningsParts, earningsSourceTint, type EarningsMonth } from '~/shared/earnings-display'
import type { CatalogRow } from '~/shared/catalog-screen'

/** A year of earnings as bars: each month's height against the best month, split into the sources it came from, each a step of the business's accent. */
export function earningsChart(months: EarningsMonth[]): NonNullable<CatalogRow['chart']> {
  const { light, dark } = dashboardPresentation
  const tint = (accent: string, card: string, percent: number) => '#' + [1, 3, 5].map(offset => {
    const amount = Number.parseInt(accent.slice(offset, offset + 2), 16)
    const background = Number.parseInt(card.slice(offset, offset + 2), 16)
    return Math.round((amount * percent + background * (100 - percent)) / 100).toString(16).padStart(2, '0')
  }).join('')
  const periods = months.map(month => {
    const parts = earningsParts(month).filter(part => part.amount > 0)
    return { parts, total: parts.reduce((sum, part) => sum + part.amount, 0) }
  })
  const maximum = Math.max(1, ...periods.map(period => period.total))
  return { height: 40, gap: 4, bars: periods.map(({ parts, total }) => ({
    height: Math.max(1, total / maximum * 100),
    segments: parts.map(part => {
      const percent = earningsSourceTint(part.key) ?? 100
      return { height: part.amount / total * 100, light: tint(light.accent, light.card, percent), dark: tint(dark.accent, dark.card, percent) }
    }),
  })) }
}
