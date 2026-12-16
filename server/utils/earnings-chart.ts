import { dashboardPresentation, type DashboardDocumentReference } from '~/shared/dashboard-presentation'
import { earningsParts, earningsSourceTint, type EarningsMonth } from '~/shared/earnings-display'
import { minorAmountToMajor } from '~/shared/prices'
import { paymentMoney } from '~/shared/payment-display'
import { formatCalendarDate } from '~/utils/timezone'
import type { CurrencyCode } from '~/shared/currencies'
import type { CatalogRow } from '~/shared/catalog-screen'

type Chart = NonNullable<CatalogRow['chart']>
/** A period's sources; `null` hides a month still to come. */
type Period = { month: string; parts: Array<{ key: string; amount: number }> | null; summary?: string; total?: number }

const { light, dark } = dashboardPresentation
const tint = (accent: string, card: string, percent: number) => '#' + [1, 3, 5].map(offset => {
  const amount = Number.parseInt(accent.slice(offset, offset + 2), 16)
  const background = Number.parseInt(card.slice(offset, offset + 2), 16)
  return Math.round((amount * percent + background * (100 - percent)) / 100).toString(16).padStart(2, '0')
}).join('')
const positive = (period: Period) => (period.parts ?? []).filter(part => part.amount > 0)
const above = (period: Period) => positive(period).reduce((sum, part) => sum + part.amount, 0)
const below = (period: Period) => -(period.parts ?? []).filter(part => part.amount < 0).reduce((sum, part) => sum + part.amount, 0)
const net = (period: Period) => (period.parts ?? []).reduce((sum, part) => sum + part.amount, 0)

/**
 * Each period against the chart's range, as Vue's: what came in rises from zero split into its sources, each a step of the business's accent, and what went out
 * (refunds beyond the period's payments) falls below zero in the full accent. Zero sits at the bottom until a period goes below it.
 */
function bars(periods: Period[]): { top: number; bottom: number; drawn: Pick<Chart, 'bars' | 'zero'> } {
  const top = Math.max(1, ...periods.map(above))
  // Zero less the largest outflow, so a chart with none ends at 0 and not -0.
  const bottom = 0 - Math.max(0, ...periods.map(below))
  const range = top - bottom
  // Each side's share of the chart; a bar's one-percent floor never reaches past its own side.
  const upper = top / range * 100
  return { top, bottom, drawn: { ...(bottom < 0 ? { zero: upper } : {}), bars: periods.map(period => ({
    height: above(period) || !below(period) ? Math.min(upper, Math.max(1, above(period) / range * 100)) : 0,
    ...(below(period) ? { below: Math.min(100 - upper, Math.max(1, below(period) / range * 100)) } : {}),
    segments: positive(period).map(part => {
      const percent = earningsSourceTint(part.key) ?? 100
      return { height: part.amount / above(period) * 100, light: tint(light.accent, light.card, percent), dark: tint(dark.accent, dark.card, percent) }
    }),
  })) } }
}

/** A year of earnings as a small picture beside a card's total. */
/** A source's step of the accent, as its part of a bar draws it; none for a source the bars don't show. */
export function earningsSourceColor(key: string): { light: string; dark: string } | undefined {
  const percent = earningsSourceTint(key)
  return percent === null ? undefined : { light: tint(light.accent, light.card, percent), dark: tint(dark.accent, dark.card, percent) }
}

export function earningsChart(months: EarningsMonth[], height = 40): Chart {
  return { height, gap: 4, ...bars(months.map(row => ({ month: row.month, parts: earningsParts(row) }))).drawn }
}

/**
 * The months as Vue's earnings chart: each month's bar over its short name, the chosen month's name filled, months still to come faded, and the axis in compact money
 * down the right edge. Each bar opens its month.
 */
export function monthsChart(periods: Period[], { locale, currency, selected, label, hidden, previous_label, next_label, table, open }: {
  locale: string; currency: string; selected: string; label: string; hidden: string; previous_label: string; next_label: string; table?: Chart['table']; open(month: string): { to: string; document: DashboardDocumentReference }
}): Chart {
  const current = new Date().toISOString().slice(0, 7)
  const { top, bottom, drawn } = bars(periods)
  const range = top - bottom
  const compact = (amount: number) => new Intl.NumberFormat(locale, { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 0 })
    .format(Math.sign(amount) * Number(minorAmountToMajor(Math.abs(Math.round(amount)), currency as CurrencyCode)))
  return { height: 224, gap: 8, label, previous_label, next_label, table, ticks: [top, top - range / 3, top - range * 2 / 3, bottom].map(compact), ...(drawn.zero === undefined ? {} : { zero: drawn.zero }),
    bars: drawn.bars.map((bar, index) => {
      const period = periods[index]!
      const date = `${period.month}-01`
      const name = formatCalendarDate(date, locale, { month: 'short' })
      const amount = period.parts === null ? hidden : paymentMoney(net(period), currency, locale)
      return { ...bar, label: name, spoken: `${name} ${amount}`,
        ...(table && period.parts !== null ? { table: { period: formatCalendarDate(date, locale, { month: 'long' }), amount: period.total === undefined ? amount : paymentMoney(period.total, currency, locale), detail: period.summary } } : {}),
        ...(period.month === selected ? { selected: true as const } : {}), ...(period.month > current ? { muted: true as const } : {}), ...open(period.month) }
    }) }
}

/**
 * Two years of monthly earnings as Vue's earnings comparison: this year in the accent and last year in the comparison accent, each a line over the months'
 * names, from the lower of zero and the least to the most either year earned; a month still to come is left out of its line. Each month opens its month.
 */
export function comparisonChart(current: { label: string; months: Array<{ month: string; total: number }> }, previous: { label: string; months: Array<{ month: string; total: number }> }, { locale, currency, selected, label, previous_label, next_label, open, future = false }: {
  future?: boolean; locale: string; currency: string; selected: string; label: string; previous_label: string; next_label: string; open(month: string): { to: string; document: DashboardDocumentReference }
}): Chart {
  const now = new Date().toISOString().slice(0, 7)
  const reported = (rows: typeof current.months) => rows.map(row => !future && row.month > now ? null : row.total)
  const these = reported(current.months), those = reported(previous.months)
  const values = [...these, ...those].filter((value): value is number => value !== null)
  const top = Math.max(1, ...values), bottom = Math.min(0, ...values), range = top - bottom
  const percent = (value: number | null) => value === null ? null : (value - bottom) / range * 100
  const compact = (amount: number) => new Intl.NumberFormat(locale, { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 0 })
    .format(Math.sign(amount) * Number(minorAmountToMajor(Math.abs(Math.round(amount)), currency as CurrencyCode)))
  return { height: 224, gap: 8, label, previous_label, next_label, ticks: [top, top - range / 3, top - range * 2 / 3, bottom].map(compact),
    bars: current.months.map(row => {
      const name = formatCalendarDate(`${row.month}-01`, locale, { month: 'short' })
      return { height: 0, segments: [], label: name, spoken: name, ...(row.month === selected ? { selected: true as const } : {}), ...(row.month > now ? { muted: true as const } : {}), ...open(row.month) }
    }),
    lines: [
      { label: previous.label, points: those.map(percent), light: light.comparison_accent, dark: dark.comparison_accent },
      { label: current.label, points: these.map(percent), light: light.accent, dark: dark.accent },
    ] }
}
