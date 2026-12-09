import { dashboardPresentation, type DashboardDocumentReference } from '~/shared/dashboard-presentation'
import { earningsParts, earningsSourceTint, type EarningsMonth } from '~/shared/earnings-display'
import { minorAmountToMajor } from '~/shared/prices'
import { paymentMoney } from '~/shared/payment-display'
import { formatCalendarDate } from '~/utils/timezone'
import type { CurrencyCode } from '~/shared/currencies'
import type { CatalogRow } from '~/shared/catalog-screen'

type Chart = NonNullable<CatalogRow['chart']>
/** A period's sources; `null` hides a month still to come. */
type Period = { month: string; parts: Array<{ key: string; amount: number }> | null }

const { light, dark } = dashboardPresentation
const tint = (accent: string, card: string, percent: number) => '#' + [1, 3, 5].map(offset => {
  const amount = Number.parseInt(accent.slice(offset, offset + 2), 16)
  const background = Number.parseInt(card.slice(offset, offset + 2), 16)
  return Math.round((amount * percent + background * (100 - percent)) / 100).toString(16).padStart(2, '0')
}).join('')
const positive = (period: Period) => (period.parts ?? []).filter(part => part.amount > 0)
const total = (period: Period) => positive(period).reduce((sum, part) => sum + part.amount, 0)

/** Each period's height against the best one, split into the sources it came from, each a step of the business's accent. */
function bars(periods: Period[]): Chart['bars'] {
  const maximum = Math.max(1, ...periods.map(total))
  return periods.map(period => ({
    height: Math.max(1, total(period) / maximum * 100),
    segments: positive(period).map(part => {
      const percent = earningsSourceTint(part.key) ?? 100
      return { height: part.amount / total(period) * 100, light: tint(light.accent, light.card, percent), dark: tint(dark.accent, dark.card, percent) }
    }),
  }))
}

/** A year of earnings as a small picture beside a card's total. */
export function earningsChart(months: EarningsMonth[], height = 40): Chart {
  return { height, gap: 4, bars: bars(months.map(row => ({ month: row.month, parts: earningsParts(row) }))) }
}

/**
 * The months as Vue's earnings chart: each month's bar over its short name, the chosen month's name filled, months still to come faded, and the axis in compact money
 * down the right edge. Each bar opens its month.
 */
export function monthsChart(periods: Period[], { locale, currency, selected, label, hidden, previous_label, next_label, open }: {
  locale: string; currency: string; selected: string; label: string; hidden: string; previous_label: string; next_label: string; open(month: string): { to: string; document: DashboardDocumentReference }
}): Chart {
  const current = new Date().toISOString().slice(0, 7)
  const top = Math.max(1, ...periods.map(total))
  const compact = (amount: number) => new Intl.NumberFormat(locale, { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 0 })
    .format(Number(minorAmountToMajor(Math.round(amount), currency as CurrencyCode)))
  return { height: 224, gap: 8, label, previous_label, next_label, ticks: [top, top * 2 / 3, top / 3, 0].map(compact),
    bars: bars(periods).map((bar, index) => {
      const period = periods[index]!
      const name = formatCalendarDate(`${period.month}-01`, locale, { month: 'short' })
      return { ...bar, label: name, spoken: `${name} ${period.parts === null ? hidden : paymentMoney(total(period), currency, locale)}`,
        ...(period.month === selected ? { selected: true as const } : {}), ...(period.month > current ? { muted: true as const } : {}), ...open(period.month) }
    }) }
}
