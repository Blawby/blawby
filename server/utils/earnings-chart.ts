import { dashboardPresentation, type DashboardDocumentReference } from '~/shared/dashboard-presentation'
import { earningsSourceTint } from '~/shared/earnings-display'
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
const above = (period: Period) => positive(period).reduce((sum, part) => sum + part.amount, 0)
const below = (period: Period) => -(period.parts ?? []).filter(part => part.amount < 0).reduce((sum, part) => sum + part.amount, 0)
const net = (period: Period) => (period.parts ?? []).reduce((sum, part) => sum + part.amount, 0)

export const shiftMonth = (month: string, by: number) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + by, 1)).toISOString().slice(0, 7)
/** The months before and after the chosen one, through the end of the business's year now: stepping past either end of a chart opens the next year's. */
const steps = (selected: string, current: string, open: (month: string) => { to: string }) => {
  const next = shiftMonth(selected, 1)
  return { previous_to: open(shiftMonth(selected, -1)).to, ...(next.slice(0, 4) <= current.slice(0, 4) ? { next_to: open(next).to } : {}) }
}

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
    segments: positive(period).map(part => ({ height: part.amount / above(period) * 100, ...earningsSourceColor(part.key)! })),
  })) } }
}

/** A source's step of the accent, as its part of a bar and its line in the legend draw it, outlined while it is still to come; none for a source the bars don't show. */
export function earningsSourceColor(key: string): { light: string; dark: string; outlined?: true } | undefined {
  const percent = earningsSourceTint(key)
  return percent === null ? undefined : { light: tint(light.accent, light.card, percent), dark: tint(dark.accent, dark.card, percent), ...(key === 'upcoming' ? { outlined: true as const } : {}) }
}

/** One month as Airbnb's Earnings draws it: a bar for each source beside the next, under the month's total; none for a month with nothing to draw. */
export function monthChart(parts: NonNullable<Period['parts']>): Chart | undefined {
  const { drawn } = bars(parts.map(part => ({ month: '', parts: [part] })))
  return parts.length ? { height: 112, gap: 4, ...drawn } : undefined
}

/**
 * The months as Airbnb's Performance: each month's bar over its short name, the chosen month's name filled, what is still to come pale and outlined, and the axis in
 * compact money down the right edge. Each bar opens its month.
 */
export function monthsChart(periods: Period[], { locale, currency, current, selected, label, hidden, previous_label, next_label, open }: {
  /** The business's month now, after which months are still to come. */
  locale: string; currency: string; current: string; selected: string; label: string; hidden: string; previous_label: string; next_label: string; open(month: string): { to: string; document: DashboardDocumentReference }
}): Chart {
  const { top, bottom, drawn } = bars(periods)
  const range = top - bottom
  const compact = (amount: number) => new Intl.NumberFormat(locale, { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 0 })
    .format(Math.sign(amount) * Number(minorAmountToMajor(Math.abs(Math.round(amount)), currency as CurrencyCode)))
  return { height: 224, gap: 8, label, previous_label, next_label, ...steps(selected, current, open), ticks: [top, top - range / 3, top - range * 2 / 3, bottom].map(compact), ...(drawn.zero === undefined ? {} : { zero: drawn.zero }),
    bars: drawn.bars.map((bar, index) => {
      const period = periods[index]!
      const date = `${period.month}-01`
      const name = formatCalendarDate(date, locale, { month: 'short' })
      const amount = period.parts === null ? hidden : paymentMoney(net(period), currency, locale)
      return { ...bar, label: name, spoken: `${name} ${amount}`,
        ...(period.month === selected ? { selected: true as const } : {}), ...open(period.month) }
    }) }
}

/**
 * Two years of monthly earnings as Vue's earnings comparison: this year in the accent and last year in the comparison accent, each a line over the months'
 * names, from the lower of zero and the least to the most either year earned; only a month with money in its year is on its line,
 * and this year's line is dashed from the business's month now on. Each month opens its month.
 */
export function comparisonChart(current: { label: string; months: Array<{ month: string; total: number | null }> }, previous: { label: string; months: Array<{ month: string; total: number | null }> }, { locale, currency, current: now, selected, label, previous_label, next_label, open }: {
  locale: string; currency: string; current: string; selected: string; label: string; previous_label: string; next_label: string; open(month: string): { to: string; document: DashboardDocumentReference }
}): Chart {
  const earned = (months: Array<{ total: number | null }>) => months.map(row => row.total || null)
  const these = earned(current.months), those = earned(previous.months)
  const values = [...these, ...those].filter((value): value is number => value !== null)
  const top = Math.max(1, ...values), bottom = Math.min(0, ...values), range = top - bottom
  const percent = (value: number | null) => value === null ? null : (value - bottom) / range * 100
  const compact = (amount: number) => new Intl.NumberFormat(locale, { style: 'currency', currency, notation: 'compact', maximumFractionDigits: 0 })
    .format(Math.sign(amount) * Number(minorAmountToMajor(Math.abs(Math.round(amount)), currency as CurrencyCode)))
  return { height: 224, gap: 8, label, previous_label, next_label, ...steps(selected, now, open), ticks: [top, top - range / 3, top - range * 2 / 3, bottom].map(compact),
    bars: current.months.map(row => {
      const name = formatCalendarDate(`${row.month}-01`, locale, { month: 'short' })
      return { height: 0, segments: [], label: name, spoken: name, ...(row.month === selected ? { selected: true as const } : {}), ...open(row.month) }
    }),
    lines: [
      { label: previous.label, points: those.map(percent), light: light.comparison_accent, dark: dark.comparison_accent },
      { label: current.label, points: these.map(percent), light: light.accent, dark: dark.accent, ...(current.months.some((row, index) => row.month > now && these[index] !== null) ? { dashed_from: Math.max(0, current.months.findLastIndex(row => row.month <= now)) } : {}) },
    ] }
}
